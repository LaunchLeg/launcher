// How long it fades, as index.html says
const FADE_MS = 150;

/**
 * Takes away the loading screen of index.html, which covers the page from the
 * window's first moment. Does nothing once it is gone.
 */
const hideSplash = () => {
	const splash = document.getElementById("splash");
	if (!splash) return;
	splash.classList.add("done");
	setTimeout(() => splash.remove(), FADE_MS);
};

export { hideSplash };
