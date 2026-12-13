import { useCallback, useMemo, useState } from "react";
import type { CampaignStatus } from "../dashboard/api";
import { formatInt } from "../dashboard/charts";
import {
	ErrorBlock,
	PageSkeleton,
	StatusBadge,
	formatRelative,
	useLoad,
} from "../dashboard/common";
import { Link, adminPaths, dashboardPath } from "../router";
import { fetchAdminCampaigns } from "./api";

const FILTERS: { value: CampaignStatus | "all"; label: string }[] = [
	{ value: "all", label: "All" },
	{ value: "live", label: "Live" },
	{ value: "draft", label: "Drafts" },
	{ value: "closed", label: "Closed" },
];

export default function CampaignsView({ onExpired, isAdmin }: { onExpired: () => void; isAdmin: boolean }) {
	const fetcher = useCallback((signal: AbortSignal) => fetchAdminCampaigns(signal), []);
	const { state, reload } = useLoad(fetcher, onExpired);
	const [filter, setFilter] = useState<CampaignStatus | "all">("all");
	const [query, setQuery] = useState("");

	const campaigns = state.status === "ready" ? state.data.campaigns : [];
	const shown = useMemo(() => {
		const needle = query.trim().toLowerCase();
		return campaigns.filter(
			(campaign) =>
				(filter === "all" || campaign.status === filter) &&
				(!needle ||
					campaign.name.toLowerCase().includes(needle) ||
					(campaign.client?.name ?? "").toLowerCase().includes(needle)),
		);
	}, [campaigns, filter, query]);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="Campaigns couldn't load" onRetry={reload}>
				{state.error.message}
			</ErrorBlock>
		);
	}

	const counts = {
		all: campaigns.length,
		live: campaigns.filter((c) => c.status === "live").length,
		draft: campaigns.filter((c) => c.status === "draft").length,
		closed: campaigns.filter((c) => c.status === "closed").length,
	};

	return (
		<div>
			<header className="db-head">
				<div>
					<p className="db-kicker">{isAdmin ? "Platform administration" : "Client workspace"}</p>
					<h1 className="db-title">Campaigns</h1>
					<p className="db-sub">{isAdmin ? "Polls across all client workspaces." : "Create and distribute polls for the clients you manage."} Results stay private even when a poll is public.</p>
				</div>
				<Link href={adminPaths.newCampaign()} className="db-button ad-link-button">
					New campaign
				</Link>
			</header>

			<div className="ad-toolbar">
				<div className="ad-segmented" role="radiogroup" aria-label="Filter by status">
					{FILTERS.map(({ value, label }) => (
						<label key={value} className={filter === value ? "is-on" : undefined}>
							<input
								type="radio"
								name="campaign-filter"
								checked={filter === value}
								onChange={() => setFilter(value)}
							/>
							{label} <span className="ad-count">{counts[value]}</span>
						</label>
					))}
				</div>
				<label className="ad-search">
					<span className="db-sr-only">Search campaigns</span>
					<input
						type="search"
						placeholder="Search by campaign or client"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
				</label>
			</div>

			{shown.length === 0 ? (
				<p className="db-muted">
					{campaigns.length === 0 ? "No campaigns yet." : "No campaigns match."}
				</p>
			) : (
				<div className="db-table-wrap">
					<table className="ad-table">
						<thead>
							<tr>
								<th scope="col">Campaign</th>
								<th scope="col">Client</th>
								<th scope="col">Status</th>
								<th scope="col" className="db-num">Options</th>
								<th scope="col" className="db-num">Votes</th>
								<th scope="col">Last vote</th>
								<th scope="col"><span className="db-sr-only">Results</span></th>
							</tr>
						</thead>
						<tbody>
							{shown.map((campaign) => (
								<tr key={campaign.id}>
									<th scope="row">
										<Link href={adminPaths.campaign(campaign.id)} className="ad-row-link">
											{campaign.name}
										</Link>
										<span className="ad-row-sub">#{campaign.id}</span>
									</th>
									<td>
										{campaign.client ? (
											isAdmin ? <Link href={adminPaths.client(campaign.client.id)}>{campaign.client.name}</Link> : campaign.client.name
										) : (
											<span className="ad-state is-missing">Unassigned</span>
										)}
									</td>
									<td><StatusBadge status={campaign.status} /></td>
									<td className="db-num">{formatInt(campaign.options)}</td>
									<td className="db-num">{formatInt(campaign.totalVotes)}</td>
									<td>{formatRelative(campaign.lastVoteAt, "–")}</td>
									<td><Link href={dashboardPath(campaign.id)}>Results</Link></td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}
