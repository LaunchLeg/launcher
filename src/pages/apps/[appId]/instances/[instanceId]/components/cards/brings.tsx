import {
	RiComputerLine,
	RiHardDrive3Line,
	RiPuzzle2Line,
	RiToolsLine,
} from "@remixicon/react";
import { useTranslations } from "use-intl";
import { useLocation } from "wouter";
import type { DiskSpace } from "#lib/core/utils.js";
import { bytesToSize } from "#lib/core/utils.js";
import { OS_NAMES } from "#lib/instance/variants.js";
import Card, {
	CardFigure,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/card.js";
import { Disk } from "#pages/apps/[appId]/instances/[instanceId]/components/cards/folder.js";
import { ModNames } from "#pages/apps/[appId]/instances/[instanceId]/components/cards/mods.js";
import type { KnownSize } from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import type { Os, ToolDetails } from "#schema/registry.js";

/*
 * What there is to know about a game before it is installed, in cards like
 * those it has afterwards.
 */

/** Where the game runs, and the registry it is from where there are several. */
const SystemCard = ({
	systems,
	registry,
}: {
	systems: Os[];
	registry: string | undefined;
}) => {
	const t = useTranslations();
	return (
		<Card icon={RiComputerLine} title={t("details.system")}>
			<CardFigure>{systems.map((os) => OS_NAMES[os]).join(", ")}</CardFigure>
			{registry && (
				<span className="truncate text-xs text-fg-muted">
					{t("details.registry", { name: registry })}
				</span>
			)}
		</Card>
	);
};

/** The tool the game opens in; opens its page. */
const ToolCard = ({
	tool,
	installed,
}: {
	tool: ToolDetails;
	installed: boolean;
}) => {
	const t = useTranslations();
	const [, setLocation] = useLocation();
	return (
		<Card
			icon={RiToolsLine}
			title={t("version.tool")}
			label={`${t("version.tool")}: ${tool.name}`}
			onOpen={() => setLocation(`~/apps/${tool.id}`)}
		>
			<CardFigure>{tool.name}</CardFigure>
			<span className="truncate text-xs text-fg-muted">
				{installed ? t("tools.install.installed") : t("tools.install.missing")}
			</span>
		</Card>
	);
};

/** The mods it can be installed with. */
const OfferedModsCard = ({
	names,
	height,
}: {
	names: string[];
	height: number;
}) => {
	const t = useTranslations();
	return (
		<Card icon={RiPuzzle2Line} title={t("cards.names.mods")}>
			<CardFigure>{t("details.mods", { count: names.length })}</CardFigure>
			<ModNames names={names} height={height} />
		</Card>
	);
};

/** What it takes or downloads, and the room there is for it. */
const SizeCard = ({
	size,
	space,
}: {
	size: KnownSize;
	space: DiskSpace | undefined;
}) => {
	const t = useTranslations();
	return (
		<Card
			icon={RiHardDrive3Line}
			title={
				size.onDisk
					? t("version.download.size.disk")
					: t("version.download.size.download")
			}
		>
			<CardFigure>{bytesToSize(size.bytes)}</CardFigure>
			{!!space?.totalBytes && (
				<Disk size={size.bytes} taken={space.usedBytes} space={space} />
			)}
		</Card>
	);
};

export { OfferedModsCard, SizeCard, SystemCard, ToolCard };
