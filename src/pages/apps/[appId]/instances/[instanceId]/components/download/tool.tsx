import { useTranslations } from "use-intl";
import AppLogo from "#components/ui/logo.js";
import { settingsCard } from "#components/ui/settings.js";
import Switch from "#components/ui/switch.js";
import type { ToolDetails } from "#schema/registry.js";

interface ToolPickerProps {
	// The tools that can open the game here, in registry order
	tools: ToolDetails[];
	// The one it opens in
	picked: ToolDetails;
	onPick: (toolId: string) => void;
	installed: (toolId: string) => boolean;
	// Whether the picked tool, when missing, installs along with the game
	withTool: boolean;
	onWithTool: (on: boolean) => void;
}

/**
 * The tool a game opens in: one row per tool to pick from when several can,
 * and when the picked one isn't installed, a switch to install it along.
 * Left out, Launch offers it later.
 */
const ToolPicker = ({
	tools,
	picked,
	onPick,
	installed,
	withTool,
	onWithTool,
}: ToolPickerProps) => {
	const t = useTranslations();
	const several = tools.length > 1;
	const missing = !installed(picked.id);
	return (
		<fieldset className="flex flex-col gap-1.5">
			<legend className="mb-1.5 flex flex-col gap-0.5 px-0.5">
				<span className="text-[13px] text-fg-muted">
					{t("tools.install.legend")}
				</span>
				{several && (
					<span className="text-xs leading-4.5 text-fg-subtle">
						{t("tools.install.pick")}
					</span>
				)}
			</legend>
			<div className={`overflow-hidden ${settingsCard}`}>
				{(several ? tools : [picked]).map((tool) => {
					const checked = tool.id === picked.id;
					const id = `install-tool-${tool.id}`;
					return (
						<label
							key={tool.id}
							htmlFor={id}
							className={`flex flex-row items-center gap-3 px-3 py-2.5 transition-colors duration-150 ease-out-quint ${several ? "cursor-pointer hover:bg-raised" : ""} ${several && checked ? "bg-tint" : ""}`}
						>
							{several && (
								<input
									id={id}
									type="radio"
									name="install-tool"
									className="size-4 shrink-0 cursor-pointer accent-accent-400"
									checked={checked}
									onChange={() => onPick(tool.id)}
								/>
							)}
							<AppLogo
								src={tool.assets.logo}
								name={tool.name}
								className="size-8"
							/>
							<span className="flex min-w-0 grow flex-col gap-0.5">
								<span className="truncate text-[13px] text-fg">
									{tool.name}
								</span>
								<span className="text-xs leading-4.5 text-fg-subtle">
									{installed(tool.id)
										? t("tools.install.installed")
										: t("tools.install.missing")}
								</span>
							</span>
						</label>
					);
				})}
				{missing && (
					<label
						htmlFor="install-tool"
						className="flex cursor-pointer flex-row items-center gap-3 px-3 py-2.5 transition-colors duration-150 ease-out-quint hover:bg-raised"
					>
						<span className="flex min-w-0 grow flex-col gap-0.5">
							<span className="text-[13px] text-fg">
								{t("tools.install.along", { tool: picked.name })}
							</span>
							<span className="text-xs leading-4.5 text-fg-subtle">
								{t("tools.install.hint")}
							</span>
						</span>
						<Switch
							id="install-tool"
							checked={withTool}
							onCheckedChange={onWithTool}
						/>
					</label>
				)}
			</div>
		</fieldset>
	);
};

export default ToolPicker;
