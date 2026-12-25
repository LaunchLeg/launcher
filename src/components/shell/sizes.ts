import { useEffect, useMemo, useState } from "react";
import { invokeCommand } from "#lib/core/errors.js";

// The sizes measured last, so a page opened again has them at once
const measured = new Map<string, number>();

/**
 * What folders take on disk, in bytes, by folder: measured when the page
 * opens or the list changes. One still being measured, or that can't be, is
 * missing.
 */
const useFolderSizes = (dirs: string[]): ReadonlyMap<string, number> => {
	const [sizes, setSizes] = useState<ReadonlyMap<string, number>>(
		() => new Map(measured),
	);
	const key = JSON.stringify([...dirs].sort());
	const asked = useMemo<string[]>(() => JSON.parse(key), [key]);
	useEffect(() => {
		if (!asked.length) return;
		let live = true;
		invokeCommand<(number | null)[]>("folder_sizes", { dirs: asked })
			.then((found) => {
				asked.forEach((dir, index) => {
					const size = found[index];
					if (size) measured.set(dir, size);
					else measured.delete(dir);
				});
				if (live) setSizes(new Map(measured));
			})
			.catch((err) => console.warn("Measuring the games failed:", err));
		return () => {
			live = false;
		};
	}, [asked]);
	return sizes;
};

export default useFolderSizes;
