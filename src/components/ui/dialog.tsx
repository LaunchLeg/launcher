import { RiCloseLine } from "@remixicon/react";
import { type MouseEvent, type ReactNode, useId, useRef } from "react";
import { useTranslations } from "use-intl";
import { revealForTray } from "#lib/system/tray.js";

type Width = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

const widths: Record<Width, string> = {
	xs: "max-w-sm",
	sm: "max-w-md",
	md: "max-w-lg",
	lg: "max-w-2xl",
	xl: "max-w-3xl",
	"2xl": "max-w-4xl",
};

interface DialogProps {
	id: string;
	title?: ReactNode;
	description?: ReactNode;
	/** Names it for screen readers where its content shows a title of its own. */
	label?: string;
	width?: Width;
	/** Alignment of the built-in header. Modal flows (auth) read better centered. */
	align?: "start" | "center";
	/** Overrides the default content container classes. */
	contentClassName?: string;
	children: ReactNode;
	onClose?: () => void;
	/**
	 * Whether its X, Escape and a click on the backdrop close it. Off while it shows
	 * something that has to end first; closeDialog still closes it.
	 */
	dismissible?: boolean;
}

const byId = (id: string) =>
	document.getElementById(id) as HTMLDialogElement | null;

/** Opens a dialog as a modal: the rest of the window stops reacting until it closes. */
const openDialog = (id: string) => {
	const dialog = byId(id);
	if (!dialog || dialog.open) return;
	dialog.showModal();
	revealForTray();
};

const closeDialog = (id: string) => byId(id)?.close();

// Whether a pointer event landed on the backdrop, outside the dialog's box
const onBackdrop = (event: MouseEvent<HTMLDialogElement>) => {
	const dialog = event.currentTarget;
	if (event.target !== dialog) return false;
	const box = dialog.getBoundingClientRect();
	return (
		event.clientX < box.left ||
		event.clientX > box.right ||
		event.clientY < box.top ||
		event.clientY > box.bottom
	);
};

/**
 * Styled modal `<dialog>`, opened and closed by id with `openDialog` and
 * `closeDialog`. While it is open everything behind it is inert; its X, a
 * click on the backdrop or Escape closes it.
 */
const Dialog = ({
	id,
	title,
	description,
	label,
	width = "xl",
	align = "start",
	contentClassName,
	children,
	onClose,
	dismissible = true,
}: DialogProps) => {
	const t = useTranslations();
	// Only a press that also started on the backdrop closes the dialog, so
	// selecting text inside and releasing outside keeps it open
	const pressedBackdrop = useRef(false);
	const labelId = useId();

	return (
		// Escape closes it from the keyboard; the click only handles the backdrop
		// biome-ignore lint/a11y/useKeyWithClickEvents: native Escape handling
		<dialog
			id={id}
			// Can take the focus itself, where no control should have it
			tabIndex={-1}
			aria-label={label}
			aria-labelledby={title ? `${labelId}-title` : undefined}
			aria-describedby={description ? `${labelId}-description` : undefined}
			onClose={onClose}
			onCancel={(event) => {
				if (!dismissible) event.preventDefault();
			}}
			onPointerDown={(event) => {
				// A dropdown open inside takes the first outside click to close
				// itself, without closing the dialog under it
				pressedBackdrop.current =
					dismissible &&
					onBackdrop(event) &&
					!event.currentTarget.querySelector(":popover-open");
			}}
			onClick={(event) => {
				if (pressedBackdrop.current && onBackdrop(event))
					event.currentTarget.close();
				pressedBackdrop.current = false;
			}}
			className={`m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] ${widths[width]} overflow-y-auto overscroll-contain rounded-dialog border border-line-field bg-surface p-4 text-start font-body text-fg-strong shadow-(--shadow-dialog) outline-none`}
		>
			<div
				className={
					contentClassName ??
					`flex flex-col gap-4 ${align === "center" ? "items-center text-center" : ""}`
				}
			>
				{(title || description) && (
					<div
						className={`flex max-w-full flex-col gap-1 ${dismissible ? (align === "center" ? "px-8" : "pr-8") : ""}`}
					>
						{title && (
							<h2
								id={`${labelId}-title`}
								className={`type-heading ${align === "center" ? "text-2xl" : "text-lg leading-6"}`}
							>
								{title}
							</h2>
						)}
						{description && (
							<span
								id={`${labelId}-description`}
								className="text-[13px] leading-5 text-fg-subtle"
							>
								{description}
							</span>
						)}
					</div>
				)}
				{children}
			</div>
			{/* Last, so the dialog still opens with the focus on what it asks */}
			{dismissible && (
				<button
					type="button"
					onClick={() => closeDialog(id)}
					title={t("common.close")}
					aria-label={t("common.close")}
					className="absolute top-3 right-3 flex size-8 cursor-pointer items-center justify-center rounded-icon-button text-fg-faint transition-colors duration-150 ease-out-quint outline-none hover:bg-tint-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-focus/60"
				>
					<RiCloseLine className="size-4.5" />
				</button>
			)}
		</dialog>
	);
};

export { closeDialog, openDialog };
export default Dialog;
