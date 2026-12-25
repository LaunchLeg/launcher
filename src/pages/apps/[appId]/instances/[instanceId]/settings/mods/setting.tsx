import { RiArrowGoBackLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { TextInput } from "#components/ui/field.js";
import Select from "#components/ui/select.js";
import Switch from "#components/ui/switch.js";
import { fitsSetting, type SettingValue } from "#lib/mods/parts.js";
import {
	isKnownTarget,
	type KnownSetting,
	type KnownTarget,
} from "#schema/registry.js";

/** Where a target puts a setting's value, in a few words. */
const targetLabel = (target: KnownTarget) => {
	switch (target.type) {
		case "env":
			return target.name;
		case "args":
			return target.value;
		case "config":
			return `${target.file} · ${target.path.join(".")}`;
	}
};

interface SettingControlProps {
	id: string;
	setting: KnownSetting;
	// What it shows: the draft's value, the stored one or the default
	value: SettingValue;
	// The user set it (or is setting it): Reset hands it back
	isSet: boolean;
	// Changed and not applied yet
	pending: boolean;
	disabled?: boolean;
	// What its config files hold now, where they were read
	current?: string;
	onChange: (value: SettingValue) => void;
	onReset: () => void;
}

/**
 * A mod setting as a row: its name and what it changes on the left, a
 * control for its type on the right, and Reset once the user set it.
 */
const SettingControl = ({
	id,
	setting,
	value,
	isSet,
	pending,
	disabled,
	current,
	onChange,
	onReset,
}: SettingControlProps) => {
	const t = useTranslations();
	// Typed text and numbers stay as typed until they fit
	const [text, setText] = useState(String(value));
	useEffect(() => setText(String(value)), [value]);
	const fits = (raw: string) => {
		const parsed = setting.type === "number" ? Number(raw) : raw;
		return raw.trim() !== "" && fitsSetting(setting, parsed);
	};
	const commit = (raw: string) => {
		setText(raw);
		if (setting.type === "number") {
			if (fits(raw)) onChange(Number(raw));
		} else if (setting.type === "text" && fits(raw)) onChange(raw);
	};
	const invalid =
		(setting.type === "number" || setting.type === "text") &&
		text !== String(value) &&
		!fits(text);

	const control = (() => {
		switch (setting.type) {
			case "toggle":
				return (
					<Switch
						id={id}
						checked={value === true}
						disabled={disabled}
						onCheckedChange={onChange}
					/>
				);
			case "select":
				return (
					<Select
						id={id}
						className="w-44"
						value={String(value)}
						disabled={disabled}
						options={setting.options.map((option) => ({
							value: option.value,
							label: option.name,
						}))}
						onChange={onChange}
					/>
				);
			case "number":
				return (
					<TextInput
						id={id}
						type="number"
						inputMode="decimal"
						className="w-28"
						mono
						min={setting.min}
						max={setting.max}
						step={setting.step ?? (setting.integer ? 1 : "any")}
						value={text}
						disabled={disabled}
						aria-invalid={invalid}
						onChange={(e) => commit(e.target.value)}
					/>
				);
			case "text":
				return (
					<TextInput
						id={id}
						className="w-56"
						placeholder={setting.placeholder}
						value={text}
						disabled={disabled}
						aria-invalid={invalid}
						onChange={(e) => commit(e.target.value)}
					/>
				);
		}
	})();

	const range =
		setting.type === "number" &&
		(setting.min !== undefined || setting.max !== undefined)
			? t("settings.mods.setting.range", {
					min: setting.min ?? "−∞",
					max: setting.max ?? "∞",
				})
			: undefined;

	return (
		<div className="flex flex-row items-start justify-between gap-6 px-3 py-2.5">
			<div className="flex min-w-0 flex-col gap-1">
				<label htmlFor={id} className="text-[13px] leading-5 text-fg">
					{setting.name}
					{pending && (
						<span className="ml-2 text-xs text-highlight">
							{t("settings.mods.setting.pending")}
						</span>
					)}
				</label>
				{setting.description && (
					<span className="text-xs leading-4.5 text-fg-subtle">
						{setting.description}
					</span>
				)}
				<div className="flex flex-row flex-wrap gap-1">
					{setting.targets.filter(isKnownTarget).map((target, index) => (
						<span
							// Targets have no id; their order is fixed by the registry
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							key={index}
							title={t(`settings.mods.setting.target.${target.type}`)}
							className="max-w-full truncate rounded-inset bg-tint-strong px-1.5 py-0.5 font-mono text-[11px] leading-4 text-fg-muted"
						>
							{targetLabel(target)}
						</span>
					))}
				</div>
				{invalid ? (
					<span className="text-xs leading-4.5 text-danger-fg">
						{range ?? t("settings.mods.setting.invalid")}
					</span>
				) : (
					range && (
						<span className="text-xs leading-4.5 text-fg-faint">{range}</span>
					)
				)}
				{current !== undefined && (
					<span className="text-xs leading-4.5 text-fg-faint">
						{t("settings.mods.setting.current", { value: current })}
					</span>
				)}
			</div>
			<div className="flex shrink-0 flex-row items-center gap-1.5">
				{control}
				<Button
					variant="ghost"
					size="icon"
					className={isSet ? "" : "invisible"}
					disabled={disabled || !isSet}
					aria-label={t("settings.mods.setting.reset", {
						name: setting.name,
					})}
					title={t("settings.mods.setting.reset_hint")}
					onClick={onReset}
				>
					<RiArrowGoBackLine />
				</Button>
			</div>
		</div>
	);
};

export default SettingControl;
