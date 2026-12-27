import { openUrl } from "@tauri-apps/plugin-opener";
import type { Block, Span } from "#lib/mods/sites/text.js";

/** A run of text with its emphasis and links. */
const Spans = ({ spans }: { spans: Span[] }) =>
	spans.map(({ text, bold, code, link }, at) => {
		if (!bold && !code && !link) return text;
		const style = `${bold ? "font-medium text-fg" : ""} ${code ? "rounded-chip bg-tint px-1 font-mono text-xs" : ""}`;
		// A list that never changes
		const key = `${at}`;
		return link ? (
			<button
				key={key}
				type="button"
				title={link}
				onClick={() => openUrl(link)}
				className={`cursor-pointer text-start underline decoration-line-strong underline-offset-2 outline-none hover:text-fg-strong focus-visible:ring-2 focus-visible:ring-focus/60 ${style}`}
			>
				{text}
			</button>
		) : (
			<span key={key} className={style}>
				{text}
			</span>
		);
	});

/** Text read from Markdown or HTML, its links opened in the browser. */
const FormattedText = ({
	blocks,
	size = "text-[13px] leading-5",
}: {
	blocks: Block[];
	size?: string;
}) => (
	<div className={`flex flex-col gap-2 wrap-anywhere text-fg-muted ${size}`}>
		{blocks.map(({ kind, spans }, index) => {
			const content = <Spans spans={spans} />;
			const key = `${index}`;
			if (kind === "heading")
				return (
					<h4 key={key} className="pt-1 text-sm font-medium text-fg">
						{content}
					</h4>
				);
			if (kind === "code")
				return (
					<pre
						key={key}
						className="overflow-x-auto rounded-inset bg-tint px-3 py-2 font-mono text-xs"
					>
						{content}
					</pre>
				);
			if (kind === "item")
				return (
					<div key={key} className="flex flex-row gap-2 ps-1">
						<span aria-hidden className="text-fg-faint">
							•
						</span>
						<p className="min-w-0 whitespace-pre-line">{content}</p>
					</div>
				);
			return (
				<p key={key} className="whitespace-pre-line">
					{content}
				</p>
			);
		})}
	</div>
);

export { Spans };
export default FormattedText;
