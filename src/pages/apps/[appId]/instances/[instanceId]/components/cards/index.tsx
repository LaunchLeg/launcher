import {
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslations } from "use-intl";
import { useAppSettings } from "#components/providers/library.js";
import { useRegistry } from "#components/providers/registry.js";
import {
	type CardId,
	type CardLayout,
	fillCards,
	MAX_WIDTH,
} from "#lib/instance/cards.js";
import { savesRequest } from "#lib/instance/saves.js";
import { instanceVariants } from "#lib/instance/variants.js";
import type { LaunchTarget } from "#lib/launch/instance.js";
import { instancePlayed } from "#lib/library/playtime.js";
import { instanceMods } from "#lib/mods/enabled.js";
import { useCardLayout } from "#lib/settings/cards.js";
import ActivityCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/activity.js";
import {
	OfferedModsCard,
	SizeCard,
	SystemCard,
	ToolCard,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/brings.js";
import CardEditor, {
	EditorBar,
	measureGrid,
} from "#pages/apps/[appId]/instances/[instanceId]/components/cards/editor.js";
import FolderCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/folder.js";
import ModsCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/mods.js";
import NewsCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/news.js";
import SavesCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/saves.js";
import ScreenshotsCard from "#pages/apps/[appId]/instances/[instanceId]/components/cards/screenshots.js";
import useSlide from "#pages/apps/[appId]/instances/[instanceId]/components/cards/slide.js";
import type { InstallCheck } from "#pages/apps/[appId]/instances/[instanceId]/hooks/installCheck.js";
import type { Play } from "#pages/apps/[appId]/instances/[instanceId]/hooks/play.js";
import type { KnownSize } from "#pages/apps/[appId]/instances/[instanceId]/hooks/size.js";
import type { InstallSpace } from "#pages/apps/[appId]/instances/[instanceId]/hooks/space.js";
import type { GameTools } from "#pages/apps/[appId]/instances/[instanceId]/hooks/tools.js";
import type { LibraryEntry } from "#schema/library.js";

/** What the page knows of a game before it is installed. */
interface Offer {
	size: KnownSize | undefined;
	tools: GameTools;
	// The name of the registry it is from, where that tells something
	registry: string | undefined;
}

type OfferCardId = "system" | "tool" | "offered" | "size";
type ShownCard = Pick<CardLayout, "width" | "height"> & {
	id: CardId | OfferCardId;
};

interface InstanceCardsProps extends LaunchTarget {
	// Undefined once it is installed
	offer: Offer | undefined;
	entry: LibraryEntry | undefined;
	install: InstallCheck;
	space: InstallSpace;
	play: Play;
	customizing: boolean;
	onDone: () => void;
}

const OFFER_CARDS: OfferCardId[] = ["system", "tool", "offered", "size"];

/**
 * The cards under the game's name, whether it is installed or not. Each
 * shows only for a game it has something to say about; all of them do while
 * the player arranges them.
 */
const InstanceCards = ({
	appId,
	instanceId,
	appData,
	instanceData,
	offer,
	entry,
	install: { installed },
	space: { diskSpace },
	play: { gameRunning },
	customizing,
	onDone,
}: InstanceCardsProps) => {
	const t = useTranslations();
	const layout = useCardLayout();
	const { toolOf } = useRegistry();
	const { settings } = useAppSettings(appId);
	const section = useRef<HTMLElement>(null);
	const grid = useRef<HTMLUListElement>(null);
	const [columns, setColumns] = useState(MAX_WIDTH);
	useSlide(grid, customizing);
	useEffect(() => {
		if (customizing) section.current?.scrollIntoView({ block: "start" });
	}, [customizing]);

	const own = installed ? entry : undefined;
	const record = instancePlayed(settings, instanceId);
	const mods = instanceMods(appData, instanceData, entry);
	const request = own && savesRequest(appData, own, settings);

	const contents: Record<CardId, (card: ShownCard) => ReactNode> = {
		activity: (card) =>
			record &&
			record.launches + record.seconds > 0 && (
				<ActivityCard record={record} running={gameRunning} {...card} />
			),
		mods: (card) =>
			own &&
			mods.registryMods + mods.localMods > 0 && (
				<ModsCard enabled={mods.enabled} height={card.height} />
			),
		saves: () =>
			request && (
				<SavesCard key={instanceId} request={request} running={gameRunning} />
			),
		news: (card) =>
			!!appData.news?.length && <NewsCard app={appData} {...card} />,
		screenshots: (card) =>
			!!appData.screenshots?.length && (
				<ScreenshotsCard app={appData} {...card} />
			),
		folder: () =>
			own && (
				<FolderCard dir={own.installPath} space={diskSpace ?? undefined} />
			),
	};
	const systems = instanceVariants(appData, instanceData);
	const needed = offer?.tools.neededTool;
	const offers: Record<OfferCardId, (card: ShownCard) => ReactNode> = {
		system: () =>
			systems.length > 0 && (
				<SystemCard systems={systems} registry={offer?.registry} />
			),
		tool: () =>
			needed && (
				<ToolCard
					tool={needed}
					installed={!!offer?.tools.toolInstalled(needed.id)}
				/>
			),
		offered: (card) =>
			mods.registryMods > 0 && (
				<OfferedModsCard names={mods.offered} height={card.height} />
			),
		size: () =>
			offer?.size && (
				<SizeCard size={offer.size} space={diskSpace ?? undefined} />
			),
	};
	const shown = layout.filter(
		(card) => !card.hidden && (customizing || contents[card.id](card)),
	);
	// What it is comes before what it was; the player arranges only the others
	const offered: ShownCard[] =
		offer && !customizing
			? OFFER_CARDS.map((id) => ({ id, width: 1, height: 1 })).filter((card) =>
					offers[card.id](card),
				)
			: [];
	// The player arranges them at their own sizes; the page leaves no gaps
	const cards = (
		customizing ? shown : fillCards<ShownCard>([...offered, ...shown], columns)
	).map((card, order) => ({
		card,
		order,
		content: { ...contents, ...offers }[card.id](card),
	}));
	// A card that is held or has focus loses both when its element moves: while
	// they are arranged, only their style orders them
	if (customizing) cards.sort((a, b) => a.card.id.localeCompare(b.card.id));
	const visible = customizing || cards.length > 0;
	const title = toolOf(appId) ? t("details.about_tool") : t("cards.title");
	useLayoutEffect(() => {
		const element = grid.current;
		if (!visible || !element) return;
		const measure = () => setColumns(measureGrid(element).columns);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		return () => observer.disconnect();
	}, [visible]);
	if (!visible) return null;

	return (
		<section
			ref={section}
			aria-label={title}
			className="instance-cards relative -mt-px shrink-0 scroll-mt-16 bg-canvas"
		>
			{customizing && <EditorBar cards={layout} onDone={onDone} />}
			<ul ref={grid} className="instance-cards-grid">
				{cards.map(({ card, order, content }) => (
					<li
						key={card.id}
						className="instance-card relative min-w-0 has-[[data-held]]:z-20"
						style={
							{
								order: customizing ? order : undefined,
								"--card-width": card.width,
								"--card-height": card.height,
							} as React.CSSProperties
						}
					>
						{customizing ? (
							<CardEditor card={card as CardLayout} empty={!content}>
								{content}
							</CardEditor>
						) : (
							content
						)}
					</li>
				))}
			</ul>
		</section>
	);
};

export default InstanceCards;
