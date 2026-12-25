import { RiAddLine, RiCloseLine, RiFileTextLine } from "@remixicon/react";
import { useEffect, useState } from "react";
import { useTranslations } from "use-intl";
import Button from "#components/ui/button.js";
import { TextArea, TextInput } from "#components/ui/field.js";
import { type EnvRow, envRows, envText, isEnvName } from "#lib/launch/env.js";

interface EnvEditorProps {
	id: string;
	// The user's variables as stored: `NAME=value` lines
	value: string;
	onChange: (value: string) => void;
	placeholder?: string;
	disabled?: boolean;
}

/**
 * Environment variables as name and value rows, or as text. Comments and
 * lines that are not variables stay as they were typed (see envRows), so
 * switching between the two loses nothing.
 */
const EnvEditor = ({
	id,
	value,
	onChange,
	placeholder,
	disabled,
}: EnvEditorProps) => {
	const t = useTranslations();
	const [asText, setAsText] = useState(false);
	// Rows as edited: a variable without a name yet only lives here
	const [rows, setRows] = useState<EnvRow[]>(() => envRows(value));
	// Text changed elsewhere (discarded, applied): the rows follow it
	useEffect(() => {
		setRows((current) =>
			envText(current) === value ? current : envRows(value),
		);
	}, [value]);

	const update = (next: EnvRow[]) => {
		setRows(next);
		onChange(envText(next));
	};
	const setRow = (index: number, row: EnvRow) =>
		update(rows.map((r, i) => (i === index ? row : r)));

	if (asText)
		return (
			<div className="flex flex-col gap-1.5">
				<TextArea
					id={id}
					mono
					rows={Math.max(3, rows.length + 1)}
					spellCheck={false}
					disabled={disabled}
					placeholder={placeholder}
					value={value}
					onChange={(e) => onChange(e.target.value)}
				/>
				<div>
					<Button variant="ghost" size="sm" onClick={() => setAsText(false)}>
						{t("launch.env.as_rows")}
					</Button>
				</div>
			</div>
		);

	return (
		<div className="flex flex-col gap-1.5">
			{rows.map((row, index) =>
				row.kind === "raw" ? (
					row.text.trim() ? (
						<div
							// Rows have no id; their place is what they are
							// biome-ignore lint/suspicious/noArrayIndexKey: see above
							key={index}
							className="flex flex-row items-center gap-1.5"
						>
							<span
								title={t("launch.env.raw_hint")}
								className="min-w-0 flex-1 truncate rounded-field border border-dashed border-line px-3 py-2 font-mono text-xs text-fg-faint"
							>
								{row.text}
							</span>
							<Button
								variant="ghost"
								size="icon"
								disabled={disabled}
								aria-label={t("launch.env.remove_line")}
								onClick={() => update(rows.filter((_, i) => i !== index))}
							>
								<RiCloseLine />
							</Button>
						</div>
					) : null
				) : (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: see above
						key={index}
						className="flex flex-row items-center gap-1.5"
					>
						<TextInput
							id={index === 0 ? id : undefined}
							mono
							className="w-2/5"
							spellCheck={false}
							disabled={disabled}
							placeholder={t("launch.env.name")}
							aria-label={t("launch.env.name")}
							aria-invalid={!!row.name && !isEnvName(row.name)}
							value={row.name}
							onChange={(e) => setRow(index, { ...row, name: e.target.value })}
						/>
						<span className="font-mono text-xs text-fg-faint">=</span>
						<TextInput
							mono
							spellCheck={false}
							disabled={disabled}
							placeholder={t("launch.env.value")}
							aria-label={t("launch.env.value_of", {
								name: row.name || "...",
							})}
							value={row.value}
							onChange={(e) => setRow(index, { ...row, value: e.target.value })}
						/>
						<Button
							variant="ghost"
							size="icon"
							disabled={disabled}
							aria-label={t("launch.env.remove", { name: row.name || "..." })}
							onClick={() => update(rows.filter((_, i) => i !== index))}
						>
							<RiCloseLine />
						</Button>
					</div>
				),
			)}
			<div className="flex flex-row gap-1">
				<Button
					variant="ghost"
					size="sm"
					disabled={disabled}
					onClick={() =>
						setRows([...rows, { kind: "var", name: "", value: "" }])
					}
				>
					<RiAddLine />
					{t("launch.env.add")}
				</Button>
				<Button variant="ghost" size="sm" onClick={() => setAsText(true)}>
					<RiFileTextLine />
					{t("launch.env.as_text")}
				</Button>
			</div>
		</div>
	);
};

export default EnvEditor;
