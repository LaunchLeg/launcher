import { useCallback } from "react";
import { useTranslations } from "use-intl";
import { isKnownTag, type KnownTag } from "#lib/library/tags.js";

/** A tag's name: translated when the launcher knows it, else as written. */
const useTagLabel = () => {
	const t = useTranslations();
	return useCallback(
		(tag: string) =>
			isKnownTag(tag) ? t(`tags.${tag.toLowerCase() as KnownTag}`) : tag,
		[t],
	);
};

const tagClass =
	"block rounded-tag border border-line-overlay bg-surface/70 px-2 py-0.5 text-xs leading-4 text-fg-muted";

interface Platform {
	// As the registry writes it
	platform: string;
	name: string;
	// There are games for it to list
	linked: boolean;
}

interface TagListProps {
	platforms: readonly Platform[];
	tags: readonly string[];
	// Open the games with one; without them, they are only labels
	onPlatform?: (platform: string) => void;
	onTag?: (tag: string) => void;
}

/** One of the labels; with `onSelect` it opens the games `title` says. */
const Label = ({
	title,
	onSelect,
	children,
}: {
	title: string;
	onSelect?: () => void;
	children: string;
}) =>
	onSelect ? (
		<button
			type="button"
			onClick={onSelect}
			title={title}
			className={`${tagClass} cursor-pointer transition-colors duration-150 ease-out-quint outline-none hover:border-line-bright hover:bg-raised/80 hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60`}
		>
			{children}
		</button>
	) : (
		<span className={tagClass}>{children}</span>
	);

/** A game's platforms and tags, as small labels. */
const TagList = ({ platforms, tags, onPlatform, onTag }: TagListProps) => {
	const t = useTranslations();
	const label = useTagLabel();
	if (!platforms.length && !tags.length) return null;
	return (
		<ul className="flex flex-row flex-wrap gap-1.5">
			{platforms.map(({ platform, name, linked }) => (
				<li key={platform}>
					<Label
						title={t("details.browse", { platform: name })}
						onSelect={
							onPlatform && linked ? () => onPlatform(platform) : undefined
						}
					>
						{name}
					</Label>
				</li>
			))}
			{tags.map((tag) => (
				<li key={tag}>
					<Label
						title={t("browse.tag_link", { tag: label(tag) })}
						onSelect={onTag && (() => onTag(tag))}
					>
						{label(tag)}
					</Label>
				</li>
			))}
		</ul>
	);
};

export { TagList, useTagLabel };
