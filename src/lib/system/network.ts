/**
 * Tells `listener` whether the system has a network at all, now and whenever
 * that changes. It can have one that doesn't reach the internet. Returns the
 * unsubscribe.
 */
const watchNetwork = (listener: (online: boolean) => void): (() => void) => {
	const tell = () => listener(navigator.onLine);
	tell();
	window.addEventListener("online", tell);
	window.addEventListener("offline", tell);
	return () => {
		window.removeEventListener("online", tell);
		window.removeEventListener("offline", tell);
	};
};

export { watchNetwork };
