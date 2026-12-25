// @vitest-environment happy-dom
import { waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

afterEach(() => {
	vi.doUnmock("#pages/browse/page.js");
	vi.restoreAllMocks();
});

const failBrowse = (options = {}) => {
	// React reports what a boundary caught there
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.doMock("#pages/browse/page.js", () => ({
		default: () => {
			throw new TypeError("no such card");
		},
	}));
	return renderApp("/browse", { registry: games, ...options });
};

test("shows and logs an error that takes the page down", async () => {
	const { screen, user, backend } = await failBrowse();
	await screen.findByRole("heading", { name: /ran into an error/ });
	expect(screen.getByText(/TypeError: no such card/)).toBeTruthy();
	await screen.findByText(/saved in launcher\.log/);
	const [{ text }] = backend.callsOf("log_page_error") as { text: string }[];
	expect(text).toContain("Page error at /browse");
	expect(text).toContain("TypeError: no such card");

	await user.click(screen.getByRole("button", { name: "Open logs folder" }));
	await waitFor(() =>
		expect(backend.callsOf("open_path")).toEqual([
			{ path: "C:\\Config\\logs" },
		]),
	);
	await user.click(
		screen.getByRole("button", { name: "Restart the launcher" }),
	);
	await waitFor(() =>
		expect(backend.callsOf("plugin:process|restart")).toHaveLength(1),
	);
});

test("doesn't claim a log it could not write", async () => {
	const { screen, backend } = await failBrowse({
		commands: {
			log_page_error: () => {
				throw { key: "errors.log_page_error.failed", values: {} };
			},
		},
	});
	await screen.findByRole("heading", { name: /ran into an error/ });
	await waitFor(() =>
		expect(backend.callsOf("log_page_error")).toHaveLength(1),
	);
	expect(screen.queryByText(/saved in launcher\.log/)).toBeNull();
});
