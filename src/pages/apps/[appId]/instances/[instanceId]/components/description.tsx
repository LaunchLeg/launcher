import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import FormattedText, { Spans } from "#components/ui/formattedText.js";
import { readSimpleText } from "#lib/core/simpleText.js";

/** A game's description under its name: a few lines of it until asked for more. */
const Description = ({ text }: { text: string }) => {
	const t = useTranslations();
	const blocks = useMemo(() => readSimpleText(text), [text]);
	const paragraph = useRef<HTMLParagraphElement>(null);
	const [whole, setWhole] = useState(false);
	const [cut, setCut] = useState(false);
	useLayoutEffect(() => {
		const element = paragraph.current;
		if (!element || whole) return;
		const measure = () => setCut(element.scrollHeight > element.clientHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [whole]);

	return (
		<div className="flex max-w-3xl flex-col items-start gap-1 text-sm text-fg-muted">
			{whole ? (
				<FormattedText blocks={blocks} size="text-sm" />
			) : (
				<p
					ref={paragraph}
					// No tooltip with all of it (see useCutText): the button shows it
					title=""
					className="line-clamp-3"
				>
					{/* Its paragraphs would take the few lines there are */}
					{blocks.map(({ spans }, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a text that never changes
						<Fragment key={index}>
							{index > 0 && " "}
							<Spans spans={spans} />
						</Fragment>
					))}
				</p>
			)}
			{(cut || whole) && (
				<button
					type="button"
					aria-expanded={whole}
					onClick={() => setWhole(!whole)}
					className="cursor-pointer rounded-chip font-medium text-fg underline decoration-line-strong decoration-dotted underline-offset-2 outline-none transition-colors duration-150 hover:text-fg-strong hover:decoration-fg-subtle focus-visible:ring-2 focus-visible:ring-focus/60"
				>
					{whole ? t("details.less") : t("details.more")}
				</button>
			)}
		</div>
	);
};

export default Description;
