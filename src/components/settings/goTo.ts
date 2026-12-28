// How long the setting that was picked stays marked
const MARK_MS = 1600;
// A setting of another page is waited for this long, looked for this often
const WAIT_MS = 2000;
const LOOK_MS = 50;

// Asks the tab a setting is on to open, when another one is
const REVEAL_EVENT = "settings:reveal";

/** Scrolls to a setting, marks it for a moment and puts the focus in it. */
const goTo = (setting: HTMLElement) => {
	setting.dispatchEvent(new Event(REVEAL_EVENT, { bubbles: true }));
	setting.scrollIntoView({ block: "center" });
	setting.dataset.found = "";
	window.setTimeout(() => delete setting.dataset.found, MARK_MS);
	setting
		.querySelector<HTMLElement>(
			"input:not(:disabled), textarea:not(:disabled), button:not(:disabled), a[href]",
		)
		?.focus({ preventScroll: true });
};

/** The same by its name, on the page that was just asked for. */
const goToLabel = (label: string, waited = 0) => {
	const setting = [
		...document.querySelectorAll<HTMLElement>("[data-setting]"),
	].find(
		(item) =>
			item.querySelector("[data-setting-label]")?.textContent?.trim() === label,
	);
	if (setting) goTo(setting);
	else if (waited < WAIT_MS)
		window.setTimeout(() => goToLabel(label, waited + LOOK_MS), LOOK_MS);
};

export { goTo, goToLabel, REVEAL_EVENT };
