import { describe, expect, it } from "vitest";
import {
	allTasks,
	type ChoiceTask,
	offeredChoices,
	pickOption,
	resolveTasks,
} from "#lib/tasks/resolve.js";

interface File {
	type: "download";
	name: string;
	os?: string[];
}

const file = (name: string, os?: string[]): File => ({
	type: "download",
	name,
	os,
});
const names = (tasks: File[]) => tasks.map((task) => task.name);

const source = (
	options: ChoiceTask<File>["options"],
	more: Partial<ChoiceTask<File>> = {},
): ChoiceTask<File> => ({
	type: "choice",
	id: "source",
	name: "Source",
	options,
	...more,
});

describe("resolveTasks", () => {
	const tasks = [
		file("base"),
		source([
			{ id: "steam", name: "Steam", tasks: [file("depot")] },
			{
				id: "direct",
				name: "Direct",
				default: true,
				tasks: [file("win.zip", ["windows"]), file("linux.zip", ["linux"])],
			},
			{ id: "mac", name: "Mac", os: ["macos"], tasks: [file("mac.zip")] },
		]),
		file("data", ["linux"]),
	];

	it("puts the picked option's tasks in place of the choice, for the variant", () => {
		expect(names(resolveTasks([tasks], "windows", undefined))).toEqual([
			"base",
			"win.zip",
		]);
		expect(names(resolveTasks([tasks], "linux", { source: "steam" }))).toEqual([
			"base",
			"depot",
			"data",
		]);
	});

	it("goes by the pick while offered, else the default, else the first", () => {
		const [choice] = offeredChoices([tasks], "windows");
		expect(choice.options.map((o) => o.id)).toEqual(["steam", "direct"]);
		expect(pickOption(choice, "steam")).toBe("steam");
		expect(pickOption(choice, "mac")).toBe("direct");
		expect(pickOption(choice, undefined)).toBe("direct");
		const [noDefault] = offeredChoices(
			[[source([{ id: "a", name: "A", tasks: [file("a")] }])]],
			"windows",
		);
		expect(pickOption(noDefault, "gone")).toBe("a");
	});

	it("offers an option only with a task for the variant", () => {
		// "mac" is for a system the launcher isn't built for
		const [linux] = offeredChoices([tasks], "linux");
		expect(linux.options.map((o) => o.id)).toEqual(["steam", "direct"]);
		const onlyLinux = source([
			{ id: "l", name: "L", tasks: [file("l", ["linux"])] },
		]);
		expect(offeredChoices([[onlyLinux]], "windows")).toEqual([]);
		expect(names(resolveTasks([[onlyLinux]], "windows", undefined))).toEqual(
			[],
		);
		// A choice for other variants is left out with its tasks
		const linuxChoice = source([{ id: "a", name: "A", tasks: [file("a")] }], {
			os: ["linux"],
		});
		expect(offeredChoices([[linuxChoice]], "windows")).toEqual([]);
	});

	it("shares one pick between choices with one id, in every list", () => {
		const mod = [
			source([
				{ id: "raw", name: "Raw", tasks: [file("mod-raw")] },
				{ id: "mirror", name: "Mirror", tasks: [] },
			]),
		];
		const version = [
			source([
				{ id: "mirror", name: "Mirror", tasks: [file("v-mirror")] },
				{ id: "raw", name: "Raw", tasks: [file("v-raw")] },
			]),
		];
		const [choice] = offeredChoices([mod, version], "windows");
		// Where first listed, and offered by the version's tasks
		expect(choice.options.map((o) => o.id)).toEqual(["raw", "mirror"]);
		expect(
			names(resolveTasks([mod, version], "windows", { source: "mirror" })),
		).toEqual(["v-mirror"]);
		expect(names(resolveTasks([mod, version], "windows", undefined))).toEqual([
			"mod-raw",
			"v-raw",
		]);
		// Without the version, the mirror has nothing to offer
		expect(
			offeredChoices([mod], "windows")[0].options.map((o) => o.id),
		).toEqual(["raw"]);
	});

	it("lists every task, of every option and variant", () => {
		expect(names(allTasks([tasks]))).toEqual([
			"base",
			"depot",
			"win.zip",
			"linux.zip",
			"mac.zip",
			"data",
		]);
	});
});
