// Runs before a download page's own scripts (see ad_filter and
// general_ad_filter in hosts.rs, which fill in the lists): lets only the
// host's own scripts and frames load, and those its page needs, so its ads
// don't. Their scripts are what covers the buttons and moves the window.
//
// Of a host that isn't known there are no domains: whichever page shows, its
// own site counts as the host, and only scripts are kept out. Its frames and
// requests may be what brings the file, so it stays out of the frames too: a
// blank one goes by the rules of the page it is in.
(() => {
	const domains = __DOMAINS__;
	const sources = __SOURCES__;
	const anyFrame = __ANY_FRAME__;
	const host = location.hostname;
	if (!domains && window !== window.top) return;
	if (
		domains &&
		!domains.some((domain) => host === domain || host.endsWith(`.${domain}`))
	)
		return;
	// The site a host is on: "example.com", or "example.co.uk"
	const siteOf = (name) => {
		const labels = name.split(".");
		const [second, top] = labels.slice(-2);
		const shared =
			top?.length === 2 && /^(ac|co|com|edu|gov|net|org)$/.test(second);
		return labels.slice(shared ? -3 : -2).join(".");
	};
	const own = domains
		? []
		: [`https://${siteOf(host)}`, `https://*.${siteOf(host)}`];
	const from = ["'self'", ...own, ...sources].join(" ");
	const add = () => {
		if (!document.head) return false;
		const policy = document.createElement("meta");
		policy.httpEquiv = "Content-Security-Policy";
		policy.content = [
			`script-src 'unsafe-inline' 'unsafe-eval' ${from}`,
			...(domains ? [`connect-src ${from}`] : []),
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
