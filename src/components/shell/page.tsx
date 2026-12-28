import type { ReactNode, Ref } from "react";
import { useTranslations } from "use-intl";
import Sidebar, { type SidebarProps } from "#components/shell/sidebar.js";

interface ShellPageProps extends SidebarProps {
	children: ReactNode;
	// The scrolling column, for pages that keep or restore their place
	scrollRef?: Ref<HTMLElement>;
}

/** A page next to the launcher's sidebar, scrolling on its own. */
const ShellPage = ({ children, scrollRef, ...sidebar }: ShellPageProps) => (
	<div className="flex h-screen flex-row font-body">
		<Sidebar {...sidebar} />
		<main
			ref={scrollRef}
			// Its scrollbar's place is kept, so pages don't shift without one
			className="@container relative flex h-full min-w-0 grow flex-col overflow-y-auto [scrollbar-gutter:stable]"
		>
			{children}
		</main>
	</div>
);

interface PageHeadProps {
	title: ReactNode;
	count?: number;
	// How many of them are shown, when a search or filter leaves some out
	found?: number;
	description?: ReactNode;
	// Search and sorting, on the right
	actions?: ReactNode;
	// A second row, like Browse's filters
	children?: ReactNode;
	ref?: Ref<HTMLDivElement>;
}

/** The title row of a page, kept in view while its games scroll under it. */
const PageHead = ({
	title,
	count,
	found = count,
	description,
	actions,
	children,
	ref,
}: PageHeadProps) => {
	const t = useTranslations();
	return (
		<div
			ref={ref}
			className="sticky top-0 z-20 shrink-0 border-b border-line bg-canvas"
		>
			<div className="flex min-h-14 flex-row flex-wrap items-center @xl:flex-nowrap gap-x-4 gap-y-2 py-2 pr-10 pl-6">
				{/* The actions narrow first, and a long title is cut before they wrap */}
				<div className="flex min-w-32 grow basis-0 flex-row items-baseline gap-3">
					<h1 className="min-w-0 truncate type-heading text-xl text-fg-strong">
						{title}
					</h1>
					{count !== undefined && (
						<span
							className="shrink-0 text-[13px] text-fg-faint tabular-nums"
							title={t("library.count", { count })}
						>
							{found === undefined || found === count
								? count
								: t("browse.results_of", { count: found, total: count })}
						</span>
					)}
					{description && (
						<span className="hidden min-w-0 shrink-[999] truncate text-[13px] text-fg-subtle @4xl:inline">
							{description}
						</span>
					)}
				</div>
				{actions && (
					<div className="flex max-w-full min-w-0 flex-row flex-wrap items-center gap-2 @xl:flex-nowrap">
						{actions}
					</div>
				)}
			</div>
			{children}
		</div>
	);
};

/** A centred message for an empty list, with what to do about it. */
const EmptyState = ({
	icon,
	header,
	description,
	children,
}: {
	icon: ReactNode;
	header: ReactNode;
	description?: ReactNode;
	children?: ReactNode;
}) => (
	<div className="flex grow flex-col items-center justify-center gap-4 px-6 py-16 text-center">
		<span className="text-fg-faint [&>svg]:size-10" aria-hidden>
			{icon}
		</span>
		<div className="flex max-w-sm flex-col gap-1">
			<h2 className="type-heading text-base text-fg-strong">{header}</h2>
			{description && (
				<p className="text-sm leading-5 text-fg-subtle">{description}</p>
			)}
		</div>
		{children && (
			<div className="flex flex-row flex-wrap justify-center gap-2">
				{children}
			</div>
		)}
	</div>
);

export { EmptyState, PageHead, ShellPage };
