import { type PointerEvent, useEffect, useRef, useState } from "react";
import { useTranslations } from "use-intl";
import { formatNumber } from "#lib/core/i18n.js";
import { sizeUnits } from "#lib/core/utils.js";

interface Series {
	key: string;
	label: string;
	// A chart colour token, like var(--color-chart-1)
	color: string;
	// One per point, oldest first; undefined where it wasn't measured
	values: (number | undefined)[];
}

interface RateChartProps {
	label: string;
	series: Series[];
	// How many points fit the width: the newest sits at the right edge
	capacity: number;
	// When each point was taken (Date.now()), same length as the values
	times: number[];
	formatRate: (bytesPerSecond: number) => string;
	// Shown instead of the plot while there is nothing to draw
	empty?: string;
}

const HEIGHT = 112;
// Room under the top gridline for its label
const TOP = 4;
// The largest unit of the scale: GB
const LARGEST = 3;

/**
 * The top of the scale: 1, 2 or 5 of a unit (KB, MB...) at or above `max`,
 * so gridline labels read as round figures. Never under 64 KB/s, so an idle
 * line stays flat instead of magnifying noise.
 */
const niceTop = (max: number) => {
	const value = Math.max(max, 64 * 1024);
	const power = Math.min(LARGEST, Math.floor(Math.log(value) / Math.log(1024)));
	const unit = 1024 ** power;
	const scaled = value / unit;
	const step =
		[1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((s) => s >= scaled) ?? 1024;
	return { top: step * unit, unit, power };
};

/**
 * A live line chart of rates over the last minutes, one axis for every
 * series. The legend gives each line's current value; hovering shows them
 * all at that moment.
 */
const RateChart = ({
	label,
	series,
	capacity,
	times,
	formatRate,
	empty,
}: RateChartProps) => {
	const t = useTranslations();
	const box = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [hover, setHover] = useState<number | undefined>(undefined);

	useEffect(() => {
		const element = box.current;
		if (!element) return;
		const observer = new ResizeObserver(([entry]) =>
			setWidth(entry.contentRect.width),
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	const count = times.length;
	const measured = series.filter((s) => s.values.some((v) => v !== undefined));
	const max = Math.max(
		0,
		...measured.flatMap((s) => s.values.map((v) => v ?? 0)),
	);
	const scale = niceTop(max);
	const plotHeight = HEIGHT - TOP;
	const x = (index: number) =>
		capacity > 1 ? ((capacity - count + index) / (capacity - 1)) * width : 0;
	const y = (value: number) =>
		TOP + plotHeight - (Math.min(value, scale.top) / scale.top) * plotHeight;
	// Lines break where a value is missing
	const path = (values: (number | undefined)[]) => {
		let d = "";
		let drawing = false;
		values.forEach((value, index) => {
			if (value === undefined) {
				drawing = false;
				return;
			}
			d += `${drawing ? "L" : "M"}${x(index).toFixed(1)},${y(value).toFixed(1)}`;
			drawing = true;
		});
		return d;
	};
	const gridValues = [scale.top, scale.top / 2, 0];
	const gridLabel = (value: number) =>
		t("version.download.speed", {
			speed: `${formatNumber(value / scale.unit, { maximumFractionDigits: 1 })} ${sizeUnits()[scale.power]}`,
		});

	const latest = (s: Series) => {
		for (let i = s.values.length - 1; i >= 0; i--) {
			const value = s.values[i];
			if (value !== undefined) return value;
		}
		return undefined;
	};

	const onMove = (event: PointerEvent<SVGSVGElement>) => {
		if (!count || !width) return;
		const left = event.currentTarget.getBoundingClientRect().left;
		const offset = event.clientX - left;
		const slot = Math.round((offset / width) * (capacity - 1));
		const index = slot - (capacity - count);
		setHover(index >= 0 && index < count ? index : undefined);
	};
	const hovered = hover !== undefined && hover < count ? hover : undefined;
	const agoSeconds =
		hovered !== undefined
			? Math.max(0, Math.round((times[count - 1] - times[hovered]) / 1000))
			: 0;

	return (
		<figure className="flex flex-col gap-2">
			<figcaption className="flex flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
				<span className="text-[13px] text-fg">{label}</span>
				{measured.length > 0 && (
					<ul className="flex flex-row flex-wrap gap-x-4 gap-y-1 text-xs text-fg-subtle tabular-nums">
						{measured.map((s) => {
							const value = latest(s);
							return (
								<li key={s.key} className="flex flex-row items-center gap-1.5">
									<span
										aria-hidden="true"
										className="h-0.5 w-3 rounded-dot"
										style={{ backgroundColor: s.color }}
									/>
									<span>{s.label}</span>
									<span className="font-medium text-fg">
										{value === undefined ? "–" : formatRate(value)}
									</span>
								</li>
							);
						})}
					</ul>
				)}
			</figcaption>
			<div ref={box} className="relative" style={{ height: HEIGHT }}>
				{measured.length === 0 || count < 2 ? (
					<div className="flex h-full items-center justify-center rounded-inset bg-tint-faint text-xs text-fg-faint">
						{empty ?? t("settings.downloads.chart.waiting")}
					</div>
				) : (
					<>
						<svg
							width={width}
							height={HEIGHT}
							role="img"
							aria-label={`${label}: ${measured
								.map((s) => {
									const value = latest(s);
									return `${s.label} ${value === undefined ? "–" : formatRate(value)}`;
								})
								.join(", ")}`}
							className="block overflow-visible"
							onPointerMove={onMove}
							onPointerLeave={() => setHover(undefined)}
						>
							{gridValues.map((value) => (
								<g key={value}>
									<line
										x1={0}
										x2={width}
										y1={y(value)}
										y2={y(value)}
										stroke="var(--color-chart-grid)"
										strokeWidth={1}
									/>
									{value > 0 && (
										<text
											x={0}
											y={y(value) + 12}
											className="fill-fg-faint text-[10px] tabular-nums"
										>
											{gridLabel(value)}
										</text>
									)}
								</g>
							))}
							{measured.map((s) => (
								<path
									key={s.key}
									d={path(s.values)}
									fill="none"
									stroke={s.color}
									strokeWidth={2}
									strokeLinejoin="round"
									strokeLinecap="round"
								/>
							))}
							{hovered !== undefined && (
								<g>
									<line
										x1={x(hovered)}
										x2={x(hovered)}
										y1={TOP}
										y2={HEIGHT}
										stroke="var(--color-chart-cursor)"
										strokeWidth={1}
									/>
									{measured.map((s) => {
										const value = s.values[hovered];
										return value === undefined ? null : (
											<circle
												key={s.key}
												cx={x(hovered)}
												cy={y(value)}
												r={4}
												fill={s.color}
												stroke="var(--color-surface)"
												strokeWidth={2}
											/>
										);
									})}
								</g>
							)}
						</svg>
						{hovered !== undefined && (
							<div
								className="pointer-events-none absolute top-0 flex min-w-32 flex-col gap-1 rounded-tooltip border border-line-strong bg-raised px-2.5 py-2 text-xs shadow-(--shadow-overlay)"
								style={
									x(hovered) > width / 2
										? { right: width - x(hovered) + 10 }
										: { left: x(hovered) + 10 }
								}
							>
								<span className="text-fg-faint">
									{agoSeconds === 0
										? t("settings.downloads.chart.now")
										: t("settings.downloads.chart.ago", {
												seconds: agoSeconds,
											})}
								</span>
								{measured.map((s) => {
									const value = s.values[hovered];
									return (
										<div
											key={s.key}
											className="flex flex-row items-center gap-1.5 tabular-nums"
										>
											<span
												aria-hidden="true"
												className="h-0.5 w-3 rounded-dot"
												style={{ backgroundColor: s.color }}
											/>
											<span className="font-medium text-fg">
												{value === undefined ? "–" : formatRate(value)}
											</span>
											<span className="text-fg-subtle">{s.label}</span>
										</div>
									);
								})}
							</div>
						)}
					</>
				)}
			</div>
		</figure>
	);
};

export default RateChart;
