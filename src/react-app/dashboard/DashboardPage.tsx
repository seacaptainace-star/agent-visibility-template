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
} from "../auth/identity";
import { inCrossSiteFrame, signOut, useIdentityUser } from "../auth/session";
import AdminPortal from "../admin/AdminPortal";
import {
	type AdminPage,
	ADMIN_PATH,
	Link,
	adminPaths,
	dashboardPath,
	navigate,
	pollPath,
} from "../router";
import { readCampaignBranding } from "../voting/metadata";
import {
	type CampaignList,
	type CampaignMetrics,
	DashboardApiError,
	downloadVoteExport,
	fetchCampaignMetrics,
	fetchCampaigns,
	isSessionExpired,
} from "./api";
import { AcceptInvitePanel, LoginPanel, NewPasswordPanel } from "./AuthPanels";
import { DailyVotesChart, ResultsByOption, formatInt, formatPct } from "./charts";
import { ErrorBlock, PageSkeleton, StatusBadge, formatRelative } from "./common";
import "./dashboard.css";

const REFRESH_MS = 30_000;

export interface DashboardPageProps {
	/** The campaign from the URL, null for the list, or "invalid". */
	campaignId: number | null | "invalid";
	/** Set when the URL is a page of the admin portal (/dashboard/admin…). */
	admin?: AdminPage;
}

/** Whether the signed-in user's session carries the admin role. The admin
 *  API re-checks this on every request; here it only decides what to show. */
function sessionIsAdmin(user: { roles?: string[]; appMetadata?: Record<string, unknown> }) {
	if (user.roles?.includes("admin")) return true;
	const authorization = user.appMetadata?.authorization as { roles?: unknown } | undefined;
	return Array.isArray(authorization?.roles) && authorization.roles.includes("admin");
}

/**
 * The client dashboard at /dashboard. Everything on it comes from the
 * login-protected dashboard API, so it shows nothing until the visitor has
 * logged in, and then only the campaigns linked to their account.
 */
export default function DashboardPage({ campaignId, admin }: DashboardPageProps) {
	const embedded = inCrossSiteFrame();
	const auth = useIdentityUser(!embedded);
	// A step left over from an email link (invite, password reset), if any.
	const [flow, setFlow] = useState<PendingFlow | null>(peekPendingFlow);
	const [expired, setExpired] = useState(false);
	const [logoutError, setLogoutError] = useState("");
	useEffect(clearPendingFlow, []);

	useEffect(() => {
		document.title = admin
			? "Admin portal · Client dashboard"
			: "Client dashboard · Live poll results";
	}, [admin]);

	const user = auth.status === "ready" ? auth.user : null;
	useEffect(() => {
		if (user) setExpired(false);
	}, [user]);

	let body: ReactNode;
	if (embedded) {
		body = (
			<ErrorBlock title="Open the dashboard in its own tab">
				Browsers can block sign-in cookies in embedded previews.{" "}
				<a href={window.location.href} target="_blank" rel="noopener noreferrer">Open dashboard in a new tab</a>.
			</ErrorBlock>
		);
	} else if (flow?.type === "invite") {
		body = <AcceptInvitePanel token={flow.token} onDone={() => setFlow(null)} />;
	} else if (auth.status === "loading") {
		body = <PageSkeleton />;
	} else if (auth.status === "unavailable") {
		body = <ErrorBlock title="Couldn't check your sign-in" onRetry={auth.retry}>{auth.message}</ErrorBlock>;
	} else if (flow?.type === "recovery" && user) {
		body = <NewPasswordPanel onDone={() => window.location.replace(dashboardPath())} />;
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
	} else if (admin) {
		body = <AdminPortal page={admin} onExpired={() => setExpired(true)} isAdmin={sessionIsAdmin(user)} />;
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
				<Link href="/">← Civic Field</Link>
				<div className="db-nav-actions">
					{user && !expired && flow?.type !== "invite" && sessionIsAdmin(user) ? (
						<span className="db-nav-switch" role="list">
							<span role="listitem">
								<Link
									href={dashboardPath()}
									className={admin ? undefined : "is-current"}
									aria-current={admin ? undefined : "page"}
								>
									Results
								</Link>
							</span>
							<span role="listitem">
								<Link
									href={ADMIN_PATH}
									className={admin ? "is-current" : undefined}
									aria-current={admin ? "page" : undefined}
								>
									Admin portal
								</Link>
							</span>
						</span>
					) : (
						<span className="db-nav-label">Client dashboard</span>
					)}
					{user && !expired && flow?.type !== "invite" && (
						<>
							<span className="db-user" title={user.email}>
								{displayName(user)}
							</span>
							<button
								type="button"
								className="db-ghost"
								onClick={() => {
									setLogoutError("");
									void signOut().catch(() => setLogoutError("Couldn't sign out. Please try again."));
								}}
							>
								Log out
							</button>
						</>
					)}
				</div>
			</nav>
			<main className="db-main">
				{logoutError && <p className="db-notice is-error" role="alert">{logoutError}</p>}
				{body}
			</main>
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
			if (isSessionExpired(error)) {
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
		!state.data.canManage &&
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

	const { viewer, campaigns, canManage } = state.data;
	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<header className="db-head">
				<div>
					<p className="db-kicker">
						{viewer.isAdmin ? "Admin · every campaign" : "Your campaigns"}
					</p>
					<h1 className="db-title">Campaign results</h1>
					{canManage && <p className="db-sub"><Link href={adminPaths.campaigns()}>Manage polls</Link> · <Link href={adminPaths.newCampaign()}>Create a poll</Link></p>}
				</div>
				<RefreshStatus
					generatedAt={state.data.generatedAt}
					refreshing={state.refreshing}
					error={state.error}
					onRefresh={reload}
				/>
			</header>

			{campaigns.length === 0 ? (
				canManage ? (
					<section className="db-empty">
						<h2>No campaigns yet</h2>
						<p>
							<Link href={adminPaths.newCampaign()}>Create the first poll</Link> in a client workspace.
						</p>
					</section>
				) : (
					<NoCampaigns viewerId={viewer.id} />
				)
			) : (
				<ul className="db-cards">
					{campaigns.map((campaign) => {
						const brand = readCampaignBranding(campaign.metadata);
						return (
							<li key={campaign.id} className="db-card">
								<p className="db-kicker db-card-kicker">
									<span>
										{campaign.client?.name ?? brand.client ?? `Campaign ${campaign.id}`}
									</span>
									<StatusBadge status={campaign.status} />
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
									{viewer.isAdmin && (
										<>
											{" · "}
											<Link href={adminPaths.campaign(campaign.id)}>Configure</Link>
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
				Your account manager gives your account access to your
				organisation's campaigns. If they ask for your account ID, it's
				below. Once access is granted, results appear here.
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
	const [exporting, setExporting] = useState(false);
	const [exportNotice, setExportNotice] = useState<string | null>(null);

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
	const exportVotes = async () => {
		setExportNotice(null);
		setExporting(true);
		try {
			await downloadVoteExport(campaign.id);
		} catch (error) {
			if (isSessionExpired(error)) onExpired();
			else setExportNotice(error instanceof Error ? error.message : "The export failed.");
		} finally {
			setExporting(false);
		}
	};

	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<p className="db-crumb">
				<Link href={dashboardPath()}>← All campaigns</Link>
			</p>
			<header className="db-head">
				<div>
					<p className="db-kicker db-card-kicker">
						<span>{campaign.client?.name ?? brand.client ?? `Campaign ${campaign.id}`}</span>
						<StatusBadge status={campaign.status} />
					</p>
					<h1 className="db-title">{campaign.name}</h1>
					<p className="db-sub">
						{campaign.participation === "public" && campaign.status !== "draft" ? (
							<Link href={pollPath(campaign.id)}>Open the public poll</Link>
						) : <span>{campaign.status === "draft" ? "Draft poll" : "Invitation-only poll"}</span>}
						{(data.access === "admin" || data.access === "manager") && (
							<>
								{" · "}
								<Link href={adminPaths.campaign(campaign.id)}>Configure campaign</Link>
							</>
						)}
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
					<div className="db-actions">
						<button
							type="button"
							className="db-ghost"
							onClick={() => downloadCsv(data)}
							disabled={data.options.length === 0}
						>
							Results CSV
						</button>
						{data.permissions.exportVotes && (
							<button
								type="button"
								className="db-ghost"
								onClick={() => void exportVotes()}
								disabled={exporting || totals.totalVotes === 0}
								title="Every vote with its time and a pseudonymous voter id"
							>
								{exporting ? "Exporting…" : "Vote-level export"}
							</button>
						)}
					</div>
				</div>
				{exportNotice && (
					<p className="db-notice is-error" role="alert">
						{exportNotice}
					</p>
				)}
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

			{data.breadth.length > 0 && (
				<section className="db-section" aria-labelledby="db-breadth-title">
					<div className="db-section-head">
						<h2 id="db-breadth-title">How many options each voter backed</h2>
						<span className="db-muted">{formatInt(totals.uniqueVoters)} voters</span>
					</div>
					<VoterBreadth breadth={data.breadth} uniqueVoters={totals.uniqueVoters} />
				</section>
			)}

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

/** Voters grouped by how many options they backed, as a compact bar table. */
function VoterBreadth({
	breadth,
	uniqueVoters,
}: {
	breadth: { picks: number; voters: number }[];
	uniqueVoters: number;
}) {
	const max = Math.max(1, ...breadth.map((row) => row.voters));
	return (
		<div className="db-table-wrap">
			<table className="db-results db-breadth">
				<thead>
					<tr>
						<th scope="col">Options backed</th>
						<th scope="col" className="db-bar-col" aria-hidden="true" />
						<th scope="col" className="db-num">Voters</th>
						<th scope="col" className="db-num">Share of voters</th>
					</tr>
				</thead>
				<tbody>
					{breadth.map((row) => (
						<tr key={row.picks}>
							<th scope="row">
								{row.picks} {row.picks === 1 ? "option" : "options"}
							</th>
							<td className="db-bar-col" aria-hidden="true">
								<span className="db-bar-track">
									<span className="db-bar" style={{ width: `${(row.voters / max) * 100}%` }} />
								</span>
							</td>
							<td className="db-num db-strong">{formatInt(row.voters)}</td>
							<td className="db-num">
								{formatPct(uniqueVoters > 0 ? row.voters / uniqueVoters : 0)}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
