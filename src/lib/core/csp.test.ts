import { describe, expect, it } from "vitest";

const configs = import.meta.glob<{
	app: { security: Record<"csp" | "devCsp", Record<string, string>> };
}>("../../../src-tauri/tauri.conf.json", { import: "default", eager: true });
const { csp, devCsp } = Object.values(configs)[0].app.security;

describe("the window's content security policy", () => {
	it("runs only the app's own scripts", () => {
		expect(csp["default-src"]).toBe("'self'");
		expect(csp["script-src"]).toBe("'self'");
		expect(devCsp["script-src"]).toBe("'self' 'unsafe-inline'");
		for (const directive of ["object-src", "frame-src", "base-uri"])
			expect(csp[directive]).toBe("'none'");
	});

	it("lets the page reach the backend and registry images", () => {
		// Windows uses http://<scheme>.localhost, Linux and macOS <scheme>:
		expect(csp["connect-src"]).toBe("'self' ipc: http://ipc.localhost");
		for (const source of [
			"asset:",
			"http://asset.localhost",
			"https:",
			"http:",
		])
			expect(csp["img-src"].split(" ")).toContain(source);
	});

	// So what breaks under it shows up in development
	it("is the same in development, but for what Vite needs", () => {
		const { "script-src": _s, "connect-src": _c, ...rest } = csp;
		const { "script-src": _ds, "connect-src": _dc, ...devRest } = devCsp;
		expect(devRest).toEqual(rest);
	});
});
