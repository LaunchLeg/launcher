interface ProgressFillProps {
	// 0 to 100; undefined when it can't be told: then it only shows that
	// something runs
	percent: number | undefined;
	// Something runs that may not move the bar for a while
	busy?: boolean;
	className?: string;
}

/** The filled part of a progress bar, inside its track. */
const ProgressFill = ({
	percent,
	busy = false,
	className = "h-full rounded-progress bg-progress",
}: ProgressFillProps) =>
	percent === undefined ? (
		// Keeps moving with reduced motion too: it is all the bar says
		<div data-shows-progress className={`progress-unknown ${className}`} />
	) : (
		<div
			className={`origin-left transition-transform duration-300 ease-out-quint ${busy ? "progress-busy" : ""} ${className}`}
			style={{ transform: `scaleX(${percent / 100})` }}
		/>
	);

export default ProgressFill;
