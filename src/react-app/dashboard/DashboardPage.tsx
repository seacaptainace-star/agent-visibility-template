import { logout } from "@netlify/identity";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	type PendingFlow,
	clearPendingFlow,
	displayName,
	peekPendingFlow,
	useIdentityUser,
} from "../auth/identity";
import { Link, dashboardPath, navigate, pollPath } from "../router";
import { readCampaignBranding } from "../voting/metadata";
import {
	type CampaignList,
	type CampaignMetrics,
	DashboardApiError,
	fetchCampaignMetrics,
	fetchCampaigns,
} from "./api";
import { AcceptInvitePanel, LoginPanel, NewPasswordPanel } from "./AuthPanels";
import { DailyVotesChart, ResultsByOption, formatInt, formatPct } from "./charts";
import "./dashboard.css";

const REFRESH_MS = 30_000;

export interface DashboardPageProps {
	/** The campaign from the URL, null for the list, or "invalid". */
	campaignId: number | null | "invalid";
}

/**
 * The client dashboard at /dashboard. Everything on it comes from the
 * login-protected dashboard API, so it shows nothing until the visitor has
 * logged in, and then only the campaigns linked to their account.
 */
export default function DashboardPage({ campaignId }: DashboardPageProps) {
	const auth = useIdentityUser();
	// A step left over from an email link (invite, password reset), if any.
	const [flow, setFlow] = useState<PendingFlow | null>(peekPendingFlow);
	const [expired, setExpired] = useState(false);
	useEffect(clearPendingFlow, []);

	useEffect(() => {
		document.title = "Client dashboard · Live poll results";
	}, []);

	const user = auth.status === "ready" ? auth.user : null;
	useEffect(() => {
		if (user) setExpired(false);
	}, [user]);

	let body: ReactNode;
	if (flow?.type === "invite") {
		body = <AcceptInvitePanel token={flow.token} onDone={() => setFlow(null)} />;
	} else if (auth.status === "loading") {
		body = <PageSkeleton />;
	} else if (flow?.type === "recovery" && user) {
		body = <NewPasswordPanel onDone={() => setFlow(null)} />;
	} else if (!user || expired) {
		body = (
			<LoginPanel
				initialNotice={
					expired
						? { tone: "info", text: "Your session has ended. Log in again to continue." }
						: flow?.type === "error"
							? { tone: "error", text: `That link couldn't be used: ${flow.message}` }
							: null
				}
			/>
		);
	} else if (campaignId === "invalid") {
		body = (
			<ErrorBlock title="That isn't a campaign id">
				Dashboard links look like <code>{dashboardPath(1)}</code>.{" "}
				<Link href={dashboardPath()}>See all your campaigns</Link>.
			</ErrorBlock>
		);
	} else if (campaignId === null) {
		body = <CampaignListView onExpired={() => setExpired(true)} />;
	} else {
		body = (
			<CampaignDetailView
				key={campaignId}
				campaignId={campaignId}
				onExpired={() => setExpired(true)}
			/>
		);
	}

	return (
		<div className="db-page">
			<nav className="db-nav" aria-label="Dashboard">
				<Link href="/">← Agent Visibility</Link>
				<div className="db-nav-actions">
					<span className="db-nav-label">Client dashboard</span>
					{user && !expired && flow?.type !== "invite" && (
						<>
							<span className="db-user" title={user.email}>
								{displayName(user)}
							</span>
							<button
								type="button"
								className="db-ghost"
								onClick={() => {
									void logout().catch(() => undefined);
								}}
							>
								Log out
							</button>
						</>
					)}
				</div>
			</nav>
			<main className="db-main">{body}</main>
		</div>
	);
}

// Data loading ---------------------------------------------------------------

type Load<T> =
	| { status: "loading" }
	| { status: "ready"; data: T; refreshing: boolean; error: Error | null }
	| { status: "error"; error: Error };

/**
 * Loads `fetcher` now and every REFRESH_MS while the tab is visible. A refresh
 * keeps the previous data on screen; a 401 reports the session as expired.
 */
function usePolling<T>(
	fetcher: (signal: AbortSignal) => Promise<T>,
	onExpired: () => void,
) {
	const [state, setState] = useState<Load<T>>({ status: "loading" });
	const controller = useRef<AbortController | null>(null);
	const onExpiredRef = useRef(onExpired);
	onExpiredRef.current = onExpired;

	const load = useCallback(async () => {
		controller.current?.abort();
		const current = new AbortController();
		controller.current = current;
		setState((prev) =>
			prev.status === "ready" ? { ...prev, refreshing: true } : prev,
		);
		try {
			const data = await fetcher(current.signal);
			if (current.signal.aborted) return;
			setState({ status: "ready", data, refreshing: false, error: null });
		} catch (error) {
			if (current.signal.aborted) return;
			if (error instanceof DashboardApiError && error.status === 401) {
				onExpiredRef.current();
				return;
			}
			const err = error instanceof Error ? error : new Error(String(error));
			setState((prev) =>
				prev.status === "ready" &&
				!(error instanceof DashboardApiError && error.status === 404)
					? { ...prev, refreshing: false, error: err }
					: { status: "error", error: err },
			);
		}
	}, [fetcher]);

	useEffect(() => {
		void load();
		const tick = () => {
			if (document.visibilityState === "visible") void load();
		};
		const timer = window.setInterval(tick, REFRESH_MS);
		document.addEventListener("visibilitychange", tick);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", tick);
			controller.current?.abort();
		};
	}, [load]);

	return { state, reload: load };
}

function formatTime(iso: string): string {
	return new Date(iso).toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
		second: "2-digit",
	});
}

function formatRelative(iso: string | null): string {
	if (!iso) return "No votes yet";
	const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
	if (seconds < 60) return "Just now";
	const units: [number, Intl.RelativeTimeFormatUnit][] = [
		[60 * 60 * 24, "day"],
		[60 * 60, "hour"],
		[60, "minute"],
	];
	const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	for (const [size, unit] of units) {
		if (seconds >= size) return format.format(-Math.floor(seconds / size), unit);
	}
	return "Just now";
}

function RefreshStatus({
	generatedAt,
	refreshing,
	error,
	onRefresh,
}: {
	generatedAt: string;
	refreshing: boolean;
	error: Error | null;
	onRefresh: () => void;
}) {
	return (
		<div className="db-refresh">
			<span className={`db-status${error ? " is-paused" : ""}`} role="status">
				{error
					? `Couldn't refresh: ${error.message}`
					: refreshing
						? "Refreshing…"
						: `Updated ${formatTime(generatedAt)}`}
			</span>
			<button type="button" className="db-ghost" onClick={onRefresh} disabled={refreshing}>
				Refresh
			</button>
		</div>
	);
}

// Campaign list --------------------------------------------------------------

function CampaignListView({ onExpired }: { onExpired: () => void }) {
	const { state, reload } = usePolling<CampaignList>(fetchCampaigns, onExpired);

	// A client with a single campaign goes straight to its results.
	const single =
		state.status === "ready" &&
		!state.data.viewer.isAdmin &&
		state.data.campaigns.length === 1
			? state.data.campaigns[0].id
			: null;
	useEffect(() => {
		if (single !== null) navigate(dashboardPath(single), { replace: true });
	}, [single]);

	if (state.status === "loading" || single !== null) return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="Your campaigns couldn't load" onRetry={reload}>
				{state.error.message}
			</ErrorBlock>
		);
	}

	const { viewer, campaigns } = state.data;
	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<header className="db-head">
				<div>
					<p className="db-kicker">
						{viewer.isAdmin ? "Admin · every campaign" : "Your campaigns"}
					</p>
					<h1 className="db-title">Campaign results</h1>
				</div>
				<RefreshStatus
					generatedAt={state.data.generatedAt}
					refreshing={state.refreshing}
					error={state.error}
					onRefresh={reload}
				/>
			</header>

			{campaigns.length === 0 ? (
				<NoCampaigns viewerId={viewer.id} />
			) : (
				<ul className="db-cards">
					{campaigns.map((campaign) => {
						const brand = readCampaignBranding(campaign.metadata);
						return (
							<li key={campaign.id} className="db-card">
								<p className="db-kicker">
									{brand.client ?? `Campaign ${campaign.id}`}
								</p>
								<h2 className="db-card-title">
									<Link href={dashboardPath(campaign.id)}>{campaign.name}</Link>
								</h2>
								<dl className="db-card-stats">
									<div>
										<dt>Votes</dt>
										<dd>{formatInt(campaign.totalVotes)}</dd>
									</div>
									<div>
										<dt>Voters</dt>
										<dd>{formatInt(campaign.uniqueVoters)}</dd>
									</div>
									<div>
										<dt>Options</dt>
										<dd>{formatInt(campaign.options)}</dd>
									</div>
								</dl>
								<p className="db-card-foot">
									Last vote: {formatRelative(campaign.lastVoteAt)}
									{viewer.isAdmin && campaign.managerId && (
										<>
											{" · "}Manager <code>{campaign.managerId}</code>
										</>
									)}
								</p>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

function NoCampaigns({ viewerId }: { viewerId: string }) {
	const [copied, setCopied] = useState(false);
	return (
		<section className="db-empty">
			<h2>No campaigns are linked to your account yet</h2>
			<p>
				Send your account manager this account ID. Once they link your
				campaigns to it, their results appear here.
			</p>
			<p className="db-account-id">
				<code>{viewerId}</code>
				<button
					type="button"
					className="db-ghost"
					onClick={() => {
						void navigator.clipboard
							?.writeText(viewerId)
							.then(() => setCopied(true))
							.catch(() => undefined);
					}}
				>
					{copied ? "Copied" : "Copy"}
				</button>
			</p>
		</section>
	);
}

// Campaign detail ------------------------------------------------------------

function downloadCsv(metrics: CampaignMetrics) {
	const escape = (value: string | number) => {
		const text = String(value);
		// Quote every field, and defuse values a spreadsheet would run as a formula.
		const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
		return `"${safe.replace(/"/g, '""')}"`;
	};
	const header = ["Option", "Votes", "Share of votes", "Share of voters"];
	const rows = [...metrics.options]
		.sort((a, b) => b.votes - a.votes || a.id - b.id)
		.map((option) => [
			option.title,
			option.votes,
			(option.share * 100).toFixed(2),
			(option.voterShare * 100).toFixed(2),
		]);
	const csv = [header, ...rows].map((row) => row.map(escape).join(",")).join("\r\n");
	const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = `campaign-${metrics.campaign.id}-results.csv`;
	link.click();
	URL.revokeObjectURL(url);
}

function CampaignDetailView({
	campaignId,
	onExpired,
}: {
	campaignId: number;
	onExpired: () => void;
}) {
	const fetcher = useCallback(
		(signal: AbortSignal) => fetchCampaignMetrics(campaignId, signal),
		[campaignId],
	);
	const { state, reload } = usePolling<CampaignMetrics>(fetcher, onExpired);

	const name = state.status === "ready" ? state.data.campaign.name : null;
	useEffect(() => {
		if (name) document.title = `${name} · Results · Client dashboard`;
	}, [name]);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		const notFound =
			state.error instanceof DashboardApiError && state.error.status === 404;
		return (
			<ErrorBlock
				title={notFound ? "No access to this campaign" : "The results couldn't load"}
				onRetry={notFound ? undefined : reload}
			>
				{notFound ? (
					<>
						Campaign {campaignId} doesn't exist or isn't linked to your account.{" "}
						<Link href={dashboardPath()}>See your campaigns</Link>.
					</>
				) : (
					state.error.message
				)}
			</ErrorBlock>
		);
	}

	const { data } = state;
	const { campaign, totals } = data;
	const brand = readCampaignBranding(campaign.metadata);

	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<p className="db-crumb">
				<Link href={dashboardPath()}>← All campaigns</Link>
			</p>
			<header className="db-head">
				<div>
					<p className="db-kicker">{brand.client ?? `Campaign ${campaign.id}`}</p>
					<h1 className="db-title">{campaign.name}</h1>
					<p className="db-sub">
						<Link href={pollPath(campaign.id)}>Open the public poll</Link>
						{" · "}
						<span>Voters never see these numbers.</span>
					</p>
				</div>
				<RefreshStatus
					generatedAt={data.generatedAt}
					refreshing={state.refreshing}
					error={state.error}
					onRefresh={reload}
				/>
			</header>

			<section className="db-kpis" aria-label="Headline numbers">
				<div className="db-hero">
					<span className="db-hero-value">{formatInt(totals.totalVotes)}</span>
					<span className="db-stat-label">Total votes</span>
				</div>
				<dl className="db-stats">
					<div className="db-stat">
						<dt className="db-stat-label">Unique voters</dt>
						<dd className="db-stat-value">{formatInt(totals.uniqueVoters)}</dd>
					</div>
					<div className="db-stat">
						<dt className="db-stat-label">Votes per voter</dt>
						<dd className="db-stat-value">
							{totals.uniqueVoters > 0 ? totals.votesPerVoter.toFixed(2) : "–"}
						</dd>
					</div>
					<div className="db-stat">
						<dt className="db-stat-label">Last 24 hours</dt>
						<dd className="db-stat-value">{formatInt(totals.votesLast24h)}</dd>
					</div>
					<div className="db-stat">
						<dt className="db-stat-label">Last 7 days</dt>
						<dd className="db-stat-value">{formatInt(totals.votesLast7d)}</dd>
					</div>
					<div className="db-stat">
						<dt className="db-stat-label">Last vote</dt>
						<dd className="db-stat-value db-stat-text">
							{formatRelative(totals.lastVoteAt)}
						</dd>
					</div>
				</dl>
			</section>

			<section className="db-section" aria-labelledby="db-results-title">
				<div className="db-section-head">
					<h2 id="db-results-title">Results by option</h2>
					<button
						type="button"
						className="db-ghost"
						onClick={() => downloadCsv(data)}
						disabled={data.options.length === 0}
					>
						Download CSV
					</button>
				</div>
				<ResultsByOption options={data.options} />
				{totals.totalVotes > 0 && (
					<p className="db-note">
						Share of votes adds up to 100%. Voters can back several options
						(one vote each), so share of voters can add up to more than 100%:
						on average each voter backed {totals.votesPerVoter.toFixed(2)}{" "}
						options, and the top option was picked by{" "}
						{formatPct(Math.max(...data.options.map((o) => o.voterShare)))} of
						voters.
					</p>
				)}
			</section>

			<section className="db-section" aria-labelledby="db-daily-title">
				<div className="db-section-head">
					<h2 id="db-daily-title">Votes per day</h2>
					<span className="db-muted">Last {data.daily.length} days, UTC</span>
				</div>
				<DailyVotesChart daily={data.daily} />
				{totals.undatedVotes > 0 && (
					<p className="db-note">
						{formatInt(totals.undatedVotes)}{" "}
						{totals.undatedVotes === 1 ? "vote was" : "votes were"} cast before
						vote times were recorded, so{" "}
						{totals.undatedVotes === 1 ? "it isn't" : "they aren't"} in this
						chart. {totals.undatedVotes === 1 ? "It is" : "They are"} included
						in every other number.
					</p>
				)}
			</section>

			<footer className="db-foot">
				Raw, unweighted counts, one vote per voter per option. Voters are
				anonymous: each is recognised by an id stored in their browser, so one
				person using two browsers, or clearing their browser data, counts as
				two voters.
			</footer>
		</div>
	);
}

// Shared bits ----------------------------------------------------------------

function ErrorBlock({
	title,
	children,
	onRetry,
}: {
	title: string;
	children: ReactNode;
	onRetry?: () => void;
}) {
	return (
		<section className="db-error" role="alert">
			<h1 className="db-title">{title}</h1>
			<p>{children}</p>
			{onRetry && (
				<button type="button" className="db-button" onClick={onRetry}>
					Try again
				</button>
			)}
		</section>
	);
}

function PageSkeleton() {
	return (
		<div className="db-skeleton" aria-busy="true" aria-label="Loading">
			<span className="db-shimmer" style={{ width: "8rem", height: "0.8rem" }} />
			<span className="db-shimmer" style={{ width: "70%", height: "2.4rem" }} />
			<span className="db-shimmer" style={{ width: "100%", height: "7rem" }} />
			<span className="db-shimmer" style={{ width: "100%", height: "14rem" }} />
		</div>
	);
}
