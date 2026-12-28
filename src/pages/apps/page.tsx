import { Redirect } from "wouter";
import { useLibraryGames } from "#components/providers/libraryGames.js";
import { useRegistry } from "#components/providers/registry.js";
import { gameHref } from "#components/shell/games.js";
import BRAND from "#lib/core/brand.js";
import { openingApp } from "#lib/library/catalog.js";

/**
 * Where the launcher opens. With a Library (BRAND_LAYOUT library): the
 * Library when it has games, Browse otherwise. Without: the game played last,
 * or the registry's first. Links and pages that lead to `/apps` land here too.
 */
const Apps = () => {
	const { games: apps } = useRegistry();
	const { games, byApp, loading } = useLibraryGames();
	if (loading) return null;
	if (BRAND.layout !== "library") {
		const app = openingApp(apps, games);
		// A registry with no games yet: Browse says so
		if (app) return <Redirect to={gameHref(app, byApp.get(app.id))} />;
		return <Redirect to="~/browse" />;
	}
	return <Redirect to={games.length ? "~/library" : "~/browse"} />;
};

export default Apps;
