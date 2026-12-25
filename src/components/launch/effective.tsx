import { RiArrowDownSLine, RiTerminalBoxLine } from "@remixicon/react";
import { useTranslations } from "use-intl";
import { quoteArg } from "#lib/launch/options.js";
import {
	type LaunchInputs,
	type LaunchSource,
	resolveLaunchOptions,
} from "#lib/launch/resolve.js";

// How a source's arguments look: the registry's quiet, the user's in the
// accent, presets and mods outlined
const tone: Record<LaunchSource["kind"], string> = {
	steam: "bg-tint text-fg-subtle",
	app: "bg-tint text-fg-muted",
	instance: "bg-tint text-fg-muted",
	"app-user": "bg-accent-400/20 text-fg",
	"instance-user": "bg-accent-400/20 text-fg",
	preset: "bg-tint-strong text-fg ring-1 ring-accent-400/40 ring-inset",
	mod: "bg-tint-strong text-highlight",
	link: "bg-tint-strong text-fg italic",
};

// Sources without a name of their own
const SOURCE_KEYS = {
	steam: "launch.effective.source.steam",
	app: "launch.effective.source.app",
	instance: "launch.effective.source.instance",
	"app-user": "launch.effective.source.app_user",
	"instance-user": "launch.effective.source.instance_user",
	link: "launch.effective.source.link",
} as const;

/** Where an argument or variable came from, in words. */
const useSourceLabel = () => {
	const t = useTranslations();
	return (source: LaunchSource) => {
		switch (source.kind) {
			case "preset":
				return source.user
					? t("launch.effective.source.user_preset", { name: source.name })
					: t("launch.effective.source.preset", { name: source.name });
			case "mod":
				return source.part
					? t("launch.effective.source.mod_part", {
							name: source.name,
							part: source.part,
						})
					: t("launch.effective.source.mod", { name: source.name });
			default:
				return t(SOURCE_KEYS[source.kind]);
		}
	};
};

interface EffectiveLaunchProps {
	// The launch as the screen's draft has it
	inputs: LaunchInputs | undefined;
}

/**
 * What the game starts with, from every place that adds to it: the same
 * resolveLaunchOptions the launch uses, run on the unapplied edits. Each
 * argument and variable names where it came from; a variable something
 * later replaced shows the old value struck through.
 */
const EffectiveLaunch = ({ inputs }: EffectiveLaunchProps) => {
	const t = useTranslations();
	const label = useSourceLabel();
	if (!inputs) return null;
	const resolved = resolveLaunchOptions(inputs);
	return (
		// A row of the section's card, which draws the border and hairlines
		<details className="group/effective flex flex-col">
			<summary className="flex cursor-pointer list-none flex-row items-center gap-2 px-3 py-2 text-[13px] text-fg outline-none focus-visible:ring-2 focus-visible:ring-focus/60 [&::-webkit-details-marker]:hidden">
				<RiTerminalBoxLine className="size-4 text-fg-faint" />
				<span className="flex-1">{t("launch.effective.title")}</span>
				<span className="text-xs text-fg-faint tabular-nums">
					{t("launch.effective.count", {
						args: resolved.args.length,
						env: resolved.env.length,
					})}
				</span>
				<RiArrowDownSLine className="size-4 text-fg-faint transition-transform duration-150 group-open/effective:rotate-180" />
			</summary>
			<div className="flex flex-col gap-3 border-t border-line-soft px-3 py-2.5">
				<div className="flex flex-col gap-1.5">
					<span className="text-xs text-fg-muted">
						{t("launch.effective.args")}
					</span>
					{resolved.args.length ? (
						<div className="flex flex-row flex-wrap gap-1">
							{resolved.args.map((arg, index) => (
								<span
									// Arguments repeat; their place tells them apart
									// biome-ignore lint/suspicious/noArrayIndexKey: see above
									key={index}
									title={label(arg.source)}
									className={`max-w-full truncate rounded-inset px-1.5 py-0.5 font-mono text-xs ${tone[arg.source.kind]}`}
								>
									{quoteArg(arg.value)}
								</span>
							))}
						</div>
					) : (
						<span className="text-xs text-fg-faint">
							{t("launch.effective.none")}
						</span>
					)}
				</div>
				<div className="flex flex-col gap-1.5">
					<span className="text-xs text-fg-muted">
						{t("launch.effective.env")}
					</span>
					{resolved.env.length ? (
						<ul className="flex flex-col gap-1">
							{resolved.env.map((v) => (
								<li key={v.name} className="flex min-w-0 flex-col">
									<span className="flex min-w-0 flex-row items-baseline gap-2">
										<span className="truncate font-mono text-xs text-fg">
											{v.name}=<span className="text-fg-muted">{v.value}</span>
										</span>
										<span className="shrink-0 text-[11px] text-fg-faint">
											{v.sources.map(label).join(", ")}
										</span>
									</span>
									{v.overridden.map((old, index) => (
										<span
											// biome-ignore lint/suspicious/noArrayIndexKey: in order
											key={index}
											title={label(old.source)}
											className="truncate pl-3 font-mono text-[11px] text-fg-faint line-through"
										>
											{old.value}
										</span>
									))}
								</li>
							))}
						</ul>
					) : (
						<span className="text-xs text-fg-faint">
							{t("launch.effective.none")}
						</span>
					)}
				</div>
			</div>
		</details>
	);
};

export default EffectiveLaunch;
