// Charts for the client dashboard. Plain HTML/CSS marks, one series each:
//   - ResultsByOption: ranked horizontal bars (largest first) in a table, so
//     every value is printed beside its bar and the table is the data view.
//   - DailyVotesChart: votes per UTC day as columns, with a hover/focus
//     readout and a table view.
// Bars use one fixed series colour (--db-series), not campaign branding:
// a client's colours must never make one option look stronger than another.
import { type CSSProperties, useId, useState } from "react";
import { readOptionDetails } from "../voting/metadata";
import type { OptionMetrics } from "./api";

export function formatInt(value: number): string {
	return value.toLocaleString();
}

export function formatPct(share: number): string {
	const pct = share * 100;
	if (pct === 0 || pct === 100) return `${pct.toFixed(0)}%`;
	return `${pct < 10 ? pct.toFixed(1) : pct.toFixed(0)}%`;
}

export function ResultsByOption({ options }: { options: OptionMetrics[] }) {
	const ranked = [...options].sort((a, b) => b.votes - a.votes || a.id - b.id);
	const max = Math.max(0, ...ranked.map((option) => option.votes));
	if (ranked.length === 0) {
		return <p className="db-muted">This campaign has no options yet.</p>;
	}
	return (
		<div className="db-table-wrap">
			<table className="db-results">
				<caption className="db-sr-only">
					Votes per option, highest first
				</caption>
				<thead>
					<tr>
						<th scope="col" className="db-rank">
							<span className="db-sr-only">Rank</span>#
						</th>
						<th scope="col">Option</th>
						<th scope="col" className="db-bar-col" aria-hidden="true" />
						<th scope="col" className="db-num">
							Votes
						</th>
						<th scope="col" className="db-num">
							Share of votes
						</th>
						<th scope="col" className="db-num">
							Share of voters
						</th>
					</tr>
				</thead>
				<tbody>
					{ranked.map((option, index) => {
						// Ties share a rank.
						const rank =
							ranked.findIndex((other) => other.votes === option.votes) + 1;
						const info = readOptionDetails(option.metadata);
						const width = max > 0 ? (option.votes / max) * 100 : 0;
						return (
							<tr key={option.id} style={{ "--db-i": index } as CSSProperties}>
								<td className="db-rank">{rank}</td>
								<th scope="row" className="db-option">
									<span className="db-option-name">
										{info.color && (
											<span
												className="db-swatch"
												style={{ background: info.color }}
												aria-hidden="true"
											/>
										)}
										{option.title}
									</span>
									{/* On narrow screens the bar sits under the name. */}
									<span className="db-bar-track db-bar-inline" aria-hidden="true">
										<span className="db-bar" style={{ width: `${width}%` }} />
									</span>
								</th>
								<td className="db-bar-col" aria-hidden="true">
									<span className="db-bar-track">
										<span className="db-bar" style={{ width: `${width}%` }} />
									</span>
								</td>
								<td className="db-num db-strong">{formatInt(option.votes)}</td>
								<td className="db-num">{formatPct(option.share)}</td>
								<td className="db-num">{formatPct(option.voterShare)}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** Clean axis ticks: 0 and up to 4 more steps of 1, 2 or 5 × 10^n. */
function niceTicks(max: number): number[] {
	if (max <= 0) return [0, 1];
	if (max <= 4) return Array.from({ length: max + 1 }, (_, i) => i);
	const rough = max / 4;
	const magnitude = 10 ** Math.floor(Math.log10(rough));
	const step =
		[1, 2, 5, 10].map((m) => m * magnitude).find((s) => s >= rough) ??
		10 * magnitude;
	const top = Math.ceil(max / step) * step;
	const ticks: number[] = [];
	for (let value = 0; value <= top; value += step) ticks.push(value);
	return ticks;
}

function formatDay(date: string, style: "short" | "long"): string {
	const parsed = new Date(`${date}T00:00:00Z`);
	return parsed.toLocaleDateString(undefined, {
		timeZone: "UTC",
		month: "short",
		day: "numeric",
		...(style === "long" ? { weekday: "short" } : {}),
	});
}

export function DailyVotesChart({
	daily,
}: {
	daily: { date: string; votes: number }[];
}) {
	const [active, setActive] = useState<number | null>(null);
	const tableId = useId();
	const ticks = niceTicks(Math.max(0, ...daily.map((d) => d.votes)));
	const top = ticks[ticks.length - 1] || 1;
	const last = daily.length - 1;
	const shown = active ?? last;
	const point = daily[shown];

	return (
		<figure className="db-daily">
			<div className="db-readout" aria-live="polite">
				{point && (
					<>
						<strong>{formatInt(point.votes)}</strong>{" "}
						<span>
							{point.votes === 1 ? "vote" : "votes"} ·{" "}
							{formatDay(point.date, "long")}
							{active === null && " (today)"}
						</span>
					</>
				)}
			</div>
			<div className="db-plot">
				<div className="db-y" aria-hidden="true">
					{ticks.map((tick) => (
						<span
							key={tick}
							className="db-tick"
							style={{ bottom: `${(tick / top) * 100}%` }}
						>
							<span className="db-tick-label">{formatInt(tick)}</span>
						</span>
					))}
				</div>
				<ol
					className="db-cols"
					aria-label="Votes per day"
					onPointerLeave={() => setActive(null)}
				>
					{daily.map((day, index) => (
						<li
							key={day.date}
							className={`db-col${index === shown ? " is-active" : ""}`}
							tabIndex={0}
							aria-label={`${formatDay(day.date, "long")}: ${formatInt(day.votes)} ${day.votes === 1 ? "vote" : "votes"}`}
							onPointerEnter={() => setActive(index)}
							onFocus={() => setActive(index)}
							onBlur={() => setActive(null)}
						>
							<span
								className="db-col-bar"
								style={{ height: `${(day.votes / top) * 100}%` }}
							/>
						</li>
					))}
				</ol>
			</div>
			<div className="db-x" aria-hidden="true">
				<span>{daily[0] && formatDay(daily[0].date, "short")}</span>
				<span>Today</span>
			</div>
			<details className="db-table-toggle">
				<summary aria-controls={tableId}>Show as table</summary>
				<table className="db-mini-table" id={tableId}>
					<thead>
						<tr>
							<th scope="col">Day (UTC)</th>
							<th scope="col" className="db-num">
								Votes
							</th>
						</tr>
					</thead>
					<tbody>
						{[...daily].reverse().map((day) => (
							<tr key={day.date}>
								<td>{formatDay(day.date, "long")}</td>
								<td className="db-num">{formatInt(day.votes)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</details>
		</figure>
	);
}
