import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef } from "react";

/*
 * Files dragged from the system onto the launcher's window. A page says which
 * it takes with useDropTarget; components/shell/fileDrop listens, shows that
 * the file can be dropped, and takes what no page does. A drop only ever opens
 * something to look at: nothing is added or installed by it.
 */

interface DropTarget {
	accepts: (path: string) => boolean;
	// Resolves false to leave the file to the one before
	onDrop: (path: string) => Promise<boolean>;
}

// The last one is asked first
const targets: { current: DropTarget }[] = [];

/** Takes files dropped anywhere on the window while the component is shown. */
const useDropTarget = (target: DropTarget) => {
	const latest = useRef(target);
	latest.current = target;
	useEffect(() => {
		targets.push(latest);
		return () => {
			targets.splice(targets.indexOf(latest), 1);
		};
	}, []);
};

// What is asked in a dialog is answered first
const asking = () => !!document.querySelector("dialog[open]");

// Only one file at a time: which of several to open isn't for us to say
const takers = (paths: string[]) => {
	const [path] = paths;
	if (paths.length !== 1 || !path || asking()) return undefined;
	const taking = targets
		.map(({ current }) => current)
		.filter((target) => target.accepts(path))
		.reverse();
	return taking.length ? { path, taking } : undefined;
};

/**
 * Tells `onOver` the file held over the window that can be dropped, undefined
 * once there is none, and hands a dropped one to who takes it. Returns the
 * unsubscribe.
 */
const watchFileDrops = (
	onOver: (path: string | undefined) => void,
	onError: (err: unknown) => void,
) => {
	const stop = getCurrentWebview().onDragDropEvent(({ payload }) => {
		if (payload.type === "enter") onOver(takers(payload.paths)?.path);
		else if (payload.type === "leave") onOver(undefined);
		else if (payload.type === "drop") {
			onOver(undefined);
			const found = takers(payload.paths);
			if (!found) return;
			(async () => {
				for (const target of found.taking)
					if (await target.onDrop(found.path)) return;
			})().catch(onError);
		}
	});
	stop.catch((err) => console.warn("Watching for dropped files failed:", err));
	return () => {
		stop.then((off) => off()).catch(() => {});
	};
};

const isJson = (path: string) => /\.json$/i.test(path);

export { isJson, useDropTarget, watchFileDrops };
