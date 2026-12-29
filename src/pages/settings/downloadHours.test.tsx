// @vitest-environment happy-dom
import { fireEvent, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";
import { renderApp } from "#/test/app.js";
import { games } from "#/test/games.js";

const show = (preferences: Record<string, unknown>) =>
	renderApp("/settings/launcher?tab=downloads", {
		registry: games,
		preferences,
	});

test("turns the download hours off with a time field left empty", async () => {
	const { screen, user, backend } = await show({
		downloadHours: true,
		downloadFrom: "02:00",
		downloadTo: "07:00",
	});
	fireEvent.change(await screen.findByLabelText("From"), {
		target: { value: "" },
	});
	const toggle = screen.getByLabelText("Download only between");
	await user.click(toggle);
	await waitFor(() =>
		expect(backend.preferences.get("downloadHours")).toBeFalsy(),
	);
	await user.click(toggle);
	expect(await screen.findByDisplayValue("02:00")).toBeTruthy();
});

test("pauses downloads during a game with the limit left empty", async () => {
	const { screen, user, backend } = await show({
		whilePlaying: "limit",
		whilePlayingLimit: 5,
	});
	fireEvent.change(await screen.findByLabelText("Speed limit during a game"), {
		target: { value: "" },
	});
	await user.click(screen.getByLabelText("While a game is running"));
	await user.click(screen.getByRole("option", { name: "Pause downloads" }));
	await waitFor(() =>
		expect(backend.preferences.get("whilePlaying")).toBe("pause"),
	);
	expect(backend.preferences.get("whilePlayingLimit")).toBe(5);
});
