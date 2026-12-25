// Runs before a download page's own scripts (see ad_filter in hosts.rs, which
// fills in the lists): lets only the host's own scripts and frames load, and
// those its page needs, so its ads don't. Their scripts are what covers the
// buttons and moves the window.
(() => {
	const domains = __DOMAINS__;
	const sources = __SOURCES__;
	const anyFrame = __ANY_FRAME__;
	const host = location.hostname;
	if (!domains.some((domain) => host === domain || host.endsWith(`.${domain}`)))
		return;
	const from = ["'self'", ...sources].join(" ");
	const add = () => {
		if (!document.head) return false;
		const policy = document.createElement("meta");
		policy.httpEquiv = "Content-Security-Policy";
		policy.content = [
			`script-src 'unsafe-inline' 'unsafe-eval' ${from}`,
			`connect-src ${from}`,
			...(anyFrame ? [] : [`frame-src ${from}`]),
		].join("; ");
		document.head.prepend(policy);
		return true;
	};
	if (add()) return;
	// The page is not parsed yet: as soon as it has a head, before what is in it
	const observer = new MutationObserver(() => {
		if (add()) observer.disconnect();
	});
	observer.observe(document, { childList: true, subtree: true });
})();
