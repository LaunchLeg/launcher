import {
	RiCloseLine,
	RiErrorWarningLine,
	RiInformationLine,
} from "@remixicon/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useTranslations } from "use-intl";
import FormattedText from "#components/ui/formattedText.js";
import { readSimpleText } from "#lib/core/simpleText.js";
import { currentNotices, noticeKey } from "#lib/library/notices.js";
import { dismissNotice, useDismissedNotices } from "#lib/settings/notices.js";
import type { Notice, RegistryDetails } from "#schema/registry.js";

interface NoticeBoxProps {
	notice: Notice;
	// Whose it is, when that isn't clear from where it is
	from?: string;
	onDismiss?: () => void;
}

/** What a registry's author tells the player. */
const NoticeBox = ({ notice, from, onDismiss }: NoticeBoxProps) => {
	const t = useTranslations();
	const { text, kind, url } = notice;
	const warning = kind === "warning";
	const Icon = warning ? RiErrorWarningLine : RiInformationLine;
	return (
		<div
			role="note"
			className="flex w-full max-w-3xl flex-row items-start gap-2 rounded-inset border border-line bg-tint-faint px-3 py-2"
		>
			<Icon
				aria-hidden
				className={`mt-0.5 size-4 shrink-0 ${warning ? "text-warning" : "text-fg-subtle"}`}
			/>
			<div className="flex max-h-32 min-w-0 grow flex-col items-start gap-1 overflow-y-auto select-text">
				{from && <span className="text-xs text-fg-subtle">{from}</span>}
				<FormattedText blocks={readSimpleText(text)} />
				{url && (
					<button
						type="button"
						title={url}
						onClick={() => openUrl(url)}
						className="cursor-pointer rounded-chip text-[13px] leading-5 text-fg underline decoration-line-strong underline-offset-2 outline-none hover:text-fg-strong focus-visible:ring-2 focus-visible:ring-focus/60"
					>
						{t("news.more")}
					</button>
				)}
			</div>
			{onDismiss && (
				<button
					type="button"
					aria-label={t("notices.dismiss")}
					title={t("notices.dismiss")}
					onClick={onDismiss}
					className="-me-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-chip text-fg-faint outline-none transition-colors duration-150 hover:bg-tint-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
				>
					<RiCloseLine className="size-4" />
				</button>
			)}
		</div>
	);
};

interface RegistryNoticesProps {
	registries: readonly (
		| Pick<RegistryDetails, "id" | "name" | "notices">
		| undefined
	)[];
	// Say which registry each is from
	named?: boolean;
	className?: string;
}

/** The registries' announcements the player hasn't dismissed. */
const RegistryNotices = ({
	registries,
	named,
	className = "",
}: RegistryNoticesProps) => {
	const dismissed = useDismissedNotices();
	const shown = registries.flatMap((registry) =>
		registry
			? currentNotices(registry.notices).flatMap((notice) => {
					const key = noticeKey(registry.id, notice);
					return dismissed.includes(key)
						? []
						: [{ key, notice, name: registry.name }];
				})
			: [],
	);
	if (!shown.length) return null;
	return (
		<div className={`flex flex-col gap-2 ${className}`}>
			{shown.map(({ key, notice, name }) => (
				<NoticeBox
					key={key}
					notice={notice}
					from={named ? name : undefined}
					onDismiss={() => {
						dismissNotice(key).catch((err) =>
							console.warn("Keeping a dismissed notice failed:", err),
						);
					}}
				/>
			))}
		</div>
	);
};

export { NoticeBox, RegistryNotices };
