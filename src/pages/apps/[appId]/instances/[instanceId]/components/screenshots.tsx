import { RiArrowLeftSLine, RiArrowRightSLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import Dialog, { openDialog } from "#components/ui/dialog.js";
import { smallPicture } from "#lib/library/pictures.js";
import type { AppDetails } from "#schema/registry.js";

const SCREENSHOTS_DIALOG = "screenshots-dialog";

/**
 * The pictures of a game, and the dialog that shows them large, one at a
 * time: `show` opens it on one.
 */
const useScreenshots = (app: AppDetails) => {
	const t = useTranslations();
	// Only an open dialog loads those the page has no room for
	const [open, setOpen] = useState(false);
	const [index, setIndex] = useState(0);
	const [failed, setFailed] = useState<string>();
	const [loaded, setLoaded] = useState<string>();
	const shots = app.screenshots ?? [];
	// A refreshed registry may have fewer
	const current = Math.max(0, Math.min(index, shots.length - 1));
	const shot = shots[current];
	const move = (by: number) =>
		setIndex((current + by + shots.length) % shots.length);
	// Once the one shown is there, those the arrows lead to
	const ready = open && !!shot && loaded === shot;
	const next = shots[(current + 1) % shots.length];
	const previous = shots[(current - 1 + shots.length) % shots.length];
	useEffect(() => {
		if (!ready) return;
		for (const address of [next, previous]) new Image().src = address;
	}, [ready, next, previous]);
	const show = (at: number) => {
		setIndex(at);
		setFailed(undefined);
		setOpen(true);
		openDialog(SCREENSHOTS_DIALOG);
	};

	const dialog = shots.length > 0 && (
		<Dialog
			id={SCREENSHOTS_DIALOG}
			width="2xl"
			title={t("screenshots.title")}
			onClose={() => setOpen(false)}
		>
			{open && (
				// biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys do what the buttons in it do
				<div
					className="flex flex-col gap-3"
					onKeyDown={(event) => {
						if (shots.length < 2) return;
						if (event.key === "ArrowLeft") move(-1);
						if (event.key === "ArrowRight") move(1);
					}}
				>
					<div className="relative flex aspect-video max-h-[70dvh] w-full items-center justify-center overflow-hidden rounded-card bg-well">
						{failed === shot ? (
							<span role="alert" className="text-[13px] text-fg-subtle">
								{t("screenshots.failed")}
							</span>
						) : (
							<>
								{/* The card's small copy, until the large one is there */}
								{smallPicture(shot) !== shot && loaded !== shot && (
									<img
										key={`small ${shot}`}
										src={smallPicture(shot)}
										alt=""
										onError={(event) => {
											event.currentTarget.style.visibility = "hidden";
										}}
										className="absolute inset-0 size-full object-contain"
									/>
								)}
								<img
									key={shot}
									src={shot}
									alt={t("screenshots.position", {
										index: current + 1,
										count: shots.length,
									})}
									onLoad={() => setLoaded(shot)}
									onError={() => setFailed(shot)}
									className="relative size-full object-contain"
								/>
							</>
						)}
					</div>
					{shots.length > 1 && (
						<div className="flex flex-row items-center justify-center gap-3">
							<Button
								size="icon"
								title={t("screenshots.previous")}
								aria-label={t("screenshots.previous")}
								onClick={() => move(-1)}
							>
								<RiArrowLeftSLine />
							</Button>
							<span className="text-[13px] text-fg-subtle tabular-nums">
								{t("screenshots.position", {
									index: current + 1,
									count: shots.length,
								})}
							</span>
							<Button
								size="icon"
								title={t("screenshots.next")}
								aria-label={t("screenshots.next")}
								onClick={() => move(1)}
							>
								<RiArrowRightSLine />
							</Button>
						</div>
					)}
				</div>
			)}
		</Dialog>
	);

	return { shots, show, dialog };
};

export default useScreenshots;
