// Runs before a download page's own scripts (see pick_download in
// challenge.rs). Many file hosts spend the user's first click on a button on
// opening an ad, and only do what the button says on the next. The window
// opens no ads, so to the user that click does nothing: this carries it on to
// the button until it does something.
//
// Only a click of the user's is carried on, and only to what they clicked, or
// to the button under an invisible sheet an ad laid over the page: one the
// page kept from the button, or one that tried to open a window and did
// nothing else.
(() => {
	// How often one click is carried on, and how long a button gets to act
	const TRIES = 3;
	const WAIT = 700;
	// How long a click takes to get to its button, if it does
	const REACH = 50;
	const CONTROLS =
		"a, button, input[type=submit], input[type=button], input[type=image], [role=button], [onclick]";

	// Counted since the page started: the windows it tried to open, and the
	// forms, requests and moves it made
	let opened = 0;
	let acted = 0;

	const site = (host) => host.split(".").slice(-2).join(".");
	// A request to the host itself is the button at work; another is an ad's
	const asks = (url) => {
		try {
			const { hostname } = new URL(url, location.href);
			if (site(hostname) === site(location.hostname)) acted++;
		} catch {}
	};
	const before = (owner, name, run) => {
		const original = owner[name];
		owner[name] = function (...args) {
			run(this, args);
			return original.apply(this, args);
		};
	};
	before(window, "open", () => {
		opened++;
	});
	// A link of the page's own making, clicked by it, opens one too
	const follows = (element) => {
		if (element instanceof Element && element.closest("a[target=_blank]"))
			opened++;
	};
	before(HTMLElement.prototype, "click", follows);
	before(EventTarget.prototype, "dispatchEvent", (target, [event]) => {
		if (event?.type === "click") follows(target);
	});
	before(window, "fetch", (_, [request]) => asks(request?.url ?? request));
	before(XMLHttpRequest.prototype, "open", (_, [, url]) => asks(url));
	before(HTMLFormElement.prototype, "submit", () => {
		acted++;
	});
	window.addEventListener("beforeunload", () => {
		acted++;
	});

	const controlAt = (element) =>
		element instanceof Element ? element.closest(CONTROLS) : null;

	// What a control says and how it is marked, without its inline styles: an
	// animation under the pointer changes those all the time
	const lookOf = (control) => {
		const copy = control?.cloneNode(true);
		for (const element of copy
			? [copy, ...copy.querySelectorAll("[style]")]
			: [])
			element.removeAttribute("style");
		return copy?.outerHTML;
	};

	// Whether a click on it does something by itself, which a page stops when
	// the click went to an ad. On another button it has nothing to stop.
	const doesItself = (control) =>
		control.matches("a[href]") ||
		(!!control.form && ["submit", "image"].includes(control.type));

	// The click being carried on, while it is
	let carried = null;

	/** Sees what the click on `clicked` did, and carries it on if nothing */
	const watch = (event, clicked, { x, y, left, openedBefore, actedBefore }) => {
		const look = lookOf(clicked);
		let reached = false;
		const reach = () => {
			reached = true;
		};
		clicked?.addEventListener("click", reach, { capture: true, once: true });
		// Whether the page changed since, beyond its animations: its styles, and
		// texts such as counters that tick on their own. The button's own text
		// is in its look.
		let changed = false;
		const isText = (node) => node.nodeType === Node.TEXT_NODE;
		const changes = new MutationObserver((records) => {
			changed ||= records.some(
				({ type, attributeName, addedNodes, removedNodes }) =>
					type === "childList"
						? ![...addedNodes, ...removedNodes].every(isText)
						: type === "attributes" && attributeName !== "style",
			);
		});
		changes.observe(document, {
			subtree: true,
			childList: true,
			characterData: true,
			attributes: true,
		});

		const carryOn = (next) => {
			// Never an ad's own link
			if (left === 0 || !next || next.disabled || next.target === "_blank")
				return;
			carried = {
				x,
				y,
				left: left - 1,
				openedBefore: opened,
				actedBefore: acted,
			};
			next.click();
			carried = null;
		};
		setTimeout(() => {
			clicked?.removeEventListener("click", reach, { capture: true });
			if (clicked?.isConnected && event.defaultPrevented && !reached) {
				changes.disconnect();
				return carryOn(clicked);
			}
			setTimeout(() => {
				changes.disconnect();
				if (opened === openedBefore || acted !== actedBefore) return;
				const there = controlAt(document.elementFromPoint(x, y));
				if (!clicked?.isConnected) return carryOn(there);
				// Changed, it is at work
				if (lookOf(clicked) !== look) return;
				// Not stopped, it did what it is for; so did one with nothing to
				// stop, if the page changed or now covers it
				if (
					doesItself(clicked)
						? event.defaultPrevented
						: !changed && there === clicked
				)
					carryOn(clicked);
			}, WAIT);
		}, REACH);
	};

	// Ads open on the press of a button too, before its click, and some
	// buttons start on it
	let openedBefore = 0;
	let actedBefore = 0;
	window.addEventListener(
		"pointerdown",
		() => {
			openedBefore = opened;
			actedBefore = acted;
		},
		true,
	);
	window.addEventListener(
		"click",
		(event) => {
			const click = event.isTrusted
				? {
						x: event.clientX,
						y: event.clientY,
						left: TRIES,
						openedBefore,
						actedBefore,
					}
				: carried;
			// One the page makes meanwhile is its own
			if (!event.isTrusted) carried = null;
			if (click) watch(event, controlAt(event.target), click);
		},
		true,
	);
})();
