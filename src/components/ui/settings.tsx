import type { ReactNode } from "react";

// The pane every settings group and list sits in, shared with the hand-built
// lists (mods, registries) so they line up with the sections around them
const card =
	"flex flex-col divide-y divide-line-soft rounded-card border border-line bg-surface shadow-(--shadow-card)";

// Padding of one row inside a card
const row = "px-3 py-2";

// A setting the search went to (see pages/settings/search), for a moment
const found =
	"scroll-my-16 transition-colors duration-300 ease-out-quint data-[found]:bg-tint-strong";

interface SectionProps {
	title: ReactNode;
	// Buttons at the right of the title, acting on the whole section
	actions?: ReactNode;
	// Quiet text under the card
	footer?: ReactNode;
	children: ReactNode;
}

/** A titled card whose rows are split by hairlines. */
const SettingsSection = ({
	title,
	actions,
	footer,
	children,
}: SectionProps) => (
	// Listed by the settings page's index (SectionIndex), which jumps here
	<section data-settings-section className="flex scroll-mt-4 flex-col gap-1.5">
		<div className="flex min-h-7 flex-row items-end justify-between gap-4 px-0.5 pb-0.5">
			<h2 className="type-label text-[13px] text-fg-subtle">{title}</h2>
			{actions && (
				<div className="flex flex-row items-center gap-1">{actions}</div>
			)}
		</div>
		<div className={card}>{children}</div>
		{footer && (
			<div className="px-0.5 pt-0.5 text-xs leading-4.5 text-fg-faint">
				{footer}
			</div>
		)}
	</section>
);

interface RowProps {
	label: ReactNode;
	hint?: ReactNode;
	// The id of the control, so clicking the label reaches it
	htmlFor?: string;
	/** None for a row that only tells something */
	children?: ReactNode;
}

/** Label and hint on the left, a compact control (switch, select) on the right. */
const SettingRow = ({ label, hint, htmlFor, children }: RowProps) => (
	// In a narrow window the control goes under the label
	<div
		data-setting
		className={`flex flex-row flex-wrap items-center justify-between gap-x-6 gap-y-2 ${row} ${found}`}
	>
		<div className="flex min-w-0 grow basis-48 flex-col gap-0.5">
			<label
				htmlFor={htmlFor}
				data-setting-label
				className="text-[13px] text-fg"
			>
				{label}
			</label>
			{hint && (
				<span data-setting-hint className="text-xs leading-4.5 text-fg-subtle">
					{hint}
				</span>
			)}
		</div>
		<div className="flex max-w-full shrink-0 flex-row items-center gap-1.5">
			{children}
		</div>
	</div>
);

/** Label above a full-width control (text, path), with the hint below it. */
const SettingField = ({ label, hint, htmlFor, children }: RowProps) => (
	<div data-setting className={`flex flex-col gap-1.5 ${row} ${found}`}>
		<label htmlFor={htmlFor} data-setting-label className="text-[13px] text-fg">
			{label}
		</label>
		{children}
		{hint && (
			<span data-setting-hint className="text-xs leading-4.5 text-fg-subtle">
				{hint}
			</span>
		)}
	</div>
);

interface NoticeProps {
	icon?: ReactNode;
	// An action under the text, like importing an installation
	action?: ReactNode;
	children: ReactNode;
}

/** A quiet card standing in for a section that has nothing to show yet. */
const Notice = ({ icon, action, children }: NoticeProps) => (
	<div className="flex flex-col items-start gap-3 rounded-card border border-line bg-surface px-3 py-2.5 shadow-(--shadow-card)">
		<div className="flex flex-row items-start gap-2.5 text-[13px] text-fg-muted">
			{icon && (
				<span className="flex h-5 shrink-0 items-center text-fg-faint [&>svg]:size-4">
					{icon}
				</span>
			)}
			<span className="leading-5">{children}</span>
		</div>
		{action}
	</div>
);

export {
	card as settingsCard,
	Notice,
	row as settingsRow,
	SettingField,
	SettingRow,
	SettingsSection,
};
