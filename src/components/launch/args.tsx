import { useTranslations } from "use-intl";
import ChipInput from "#components/ui/chips.js";
import Switch from "#components/ui/switch.js";
import { joinArgs, quoteArg, tokenizeArgs } from "#lib/launch/options.js";
import type { ArgsMode } from "#schema/library.js";

interface ArgsEditorProps {
	id: string;
	// The user's arguments, as stored: one string
	value: string;
	onChange: (value: string) => void;
	mode: ArgsMode;
	onModeChange: (mode: ArgsMode) => void;
	// The arguments these add to (or replace): the registry's and the
	// app-wide ones before them
	defaults: string[];
	disabled?: boolean;
}

/**
 * The user's startup arguments as chips, after the ones they add to. With
 * "Replace", those are left out, and shown struck through below.
 */
const ArgsEditor = ({
	id,
	value,
	onChange,
	mode,
	onModeChange,
	defaults,
	disabled,
}: ArgsEditorProps) => {
	const t = useTranslations();
	const replace = mode === "replace";
	return (
		<div className="flex flex-col gap-2">
			<ChipInput
				id={id}
				value={tokenizeArgs(value)}
				onChange={(tokens) => onChange(joinArgs(tokens))}
				disabled={disabled}
				placeholder={t("launch.args.placeholder")}
				removeLabel={(token) => t("launch.args.remove", { arg: token })}
				before={
					!replace &&
					defaults.map((token, index) => (
						<span
							// Arguments repeat; their place tells them apart
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							key={index}
							title={t("launch.args.default_hint")}
							className="rounded-inset border border-dashed border-line px-1.5 py-0.5 font-mono text-xs text-fg-faint"
						>
							{quoteArg(token)}
						</span>
					))
				}
			/>
			<div className="flex flex-row items-center justify-between gap-4">
				<div className="flex min-w-0 flex-col gap-0.5">
					<label htmlFor={`${id}-replace`} className="text-xs text-fg-muted">
						{t("launch.args.replace")}
					</label>
					<span className="text-xs leading-4.5 text-fg-subtle">
						{t("launch.args.replace_hint")}
					</span>
					{replace && defaults.length > 0 && (
						<span className="truncate font-mono text-[11px] text-fg-faint line-through">
							{joinArgs(defaults)}
						</span>
					)}
				</div>
				<Switch
					id={`${id}-replace`}
					checked={replace}
					disabled={disabled}
					onCheckedChange={(on) => onModeChange(on ? "replace" : "append")}
				/>
			</div>
		</div>
	);
};

export default ArgsEditor;
