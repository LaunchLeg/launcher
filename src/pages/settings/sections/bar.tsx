import ProgressFill from "#components/ui/progressFill.js";

interface BarProps {
	// Undefined when it can't be told, see ProgressFill
	percent: number | undefined;
	label: string;
	busy?: boolean;
}

/** A thin bar for a queue item or a drive. */
const Bar = ({ percent, label, busy }: BarProps) => (
	<div
		role="progressbar"
		aria-label={label}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={percent === undefined ? undefined : Math.round(percent)}
		className="h-1 overflow-hidden rounded-progress bg-track"
	>
		<ProgressFill percent={percent} busy={busy} />
	</div>
);

export default Bar;
