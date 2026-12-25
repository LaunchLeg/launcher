import { RiImageLine } from "@remixicon/react";
import { useState } from "react";
import { useTranslations } from "use-intl";
import SmallImage from "#components/ui/smallImage.js";
import Card, {
	type CardSize,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";
import useScreenshots from "#pages/apps/[appId]/instances/[instanceId]/components/screenshots.js";
import type { AppDetails } from "#schema/registry.js";

/** The first of the pictures of the game; opens them all, one at a time. */
const ScreenshotsCard = ({
	app,
	width,
	height,
}: CardSize & {
	app: AppDetails;
}) => {
	const t = useTranslations();
	const [failed, setFailed] = useState<readonly string[]>([]);
	const { shots, show, dialog } = useScreenshots(app);
	if (!shots.length) return null;

	return (
		<>
			<Card
				icon={RiImageLine}
				title={t("screenshots.title")}
				onOpen={() => show(0)}
			>
				<div
					className="grid min-h-0 grow auto-rows-fr gap-1"
					style={{
						gridTemplateColumns: `repeat(${Math.min(width, shots.length)}, minmax(0, 1fr))`,
					}}
				>
					{shots.slice(0, width * height).map((address) => (
						<span
							key={address}
							className="min-h-0 overflow-hidden rounded-inset bg-well"
						>
							{!failed.includes(address) && (
								<SmallImage
									src={address}
									alt=""
									decoding="async"
									onFail={() => setFailed((prev) => [...prev, address])}
									className="size-full object-cover"
								/>
							)}
						</span>
					))}
				</div>
			</Card>
			{dialog}
		</>
	);
};

export default ScreenshotsCard;
