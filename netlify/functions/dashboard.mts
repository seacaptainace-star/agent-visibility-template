// Client dashboard API: the full results of each campaign, for signed-in
// clients and admins only. The public voting API (votes.mts) never returns
// counts; this is the only place they can be read.
//
//   GET /api/dashboard/campaigns               The campaigns the signed-in user can see, with headline numbers.
//   GET /api/dashboard/campaigns/<id>          Full metrics for one of those campaigns.
//   GET /api/dashboard/campaigns/<id>/export   Every vote in the campaign as CSV (analysts and admins).
//
// Access is decided per request from the Netlify Identity session (the
// `nf_jwt` cookie set when the user logs in on /dashboard), see
// netlify/lib/access.mts:
//
//   - A user with the `admin` role sees every campaign.
//   - Anyone else sees only the campaigns of the clients they are a member of.
//     Admins add members in the admin portal (/dashboard/admin).
//
// Not signed in -> 401. A campaign that doesn't exist and a campaign that
// belongs to someone else both return the same 404, so the API never reveals
// which campaign ids exist.
import type { Config, Context } from "@netlify/functions";
import {
	type AccessLevel,
	type Viewer,
	campaignAccess,
	canExportVotes,
	currentViewer,
	errorResponse,
	json,
	managedClientIds,
	parseId,
	privateNoStore,
	rows,
	sql,
	toIso,
} from "../lib/access.mts";
import { IdentityUnavailable } from "../lib/identity-session.mts";

// Number of days (including today, in UTC) covered by the votes-per-day series.
const DAILY_WINDOW_DAYS = 14;

type CampaignSummaryRow = {
	id: number;
	name: string;
	metadata: unknown;
	status: string;
	client_id: number | null;
	client_name: string | null;
	access: AccessLevel | null;
	options: number;
	total_votes: number;
	unique_voters: number;
	last_vote_at: string | null;
};

async function listCampaigns(viewer: Viewer): Promise<CampaignSummaryRow[]> {
	// Per-campaign aggregates are computed in subqueries so the option count and
	// the vote counts don't multiply each other through the joins.
	return viewer.isAdmin
		? rows<CampaignSummaryRow>(sql()`
			SELECT c.id, c.name, c.metadata, c.status, c.client_id, cl.name AS client_name,
				NULL AS access,
				(SELECT COUNT(*)::int FROM options oc WHERE oc.campaign_id = c.id) AS options,
				COUNT(v.user_id)::int AS total_votes,
				COUNT(DISTINCT v.user_id)::int AS unique_voters,
				MAX(v.created_at) AS last_vote_at
			FROM campaigns c
			LEFT JOIN clients cl ON cl.id = c.client_id
			LEFT JOIN options o ON o.campaign_id = c.id
			LEFT JOIN votes v ON v.option_id = o.id
			GROUP BY c.id, cl.name
			ORDER BY c.id
		`)
		: rows<CampaignSummaryRow>(sql()`
			SELECT c.id, c.name, c.metadata, c.status, c.client_id, cl.name AS client_name,
				m.access,
				(SELECT COUNT(*)::int FROM options oc WHERE oc.campaign_id = c.id) AS options,
				COUNT(v.user_id)::int AS total_votes,
				COUNT(DISTINCT v.user_id)::int AS unique_voters,
				MAX(v.created_at) AS last_vote_at
			FROM campaigns c
			JOIN client_members m ON m.client_id = c.client_id AND m.user_id = ${viewer.id}
			LEFT JOIN clients cl ON cl.id = c.client_id
			LEFT JOIN options o ON o.campaign_id = c.id
			LEFT JOIN votes v ON v.option_id = o.id
			GROUP BY c.id, cl.name, m.access
			ORDER BY c.id
		`);
}

function clientRef(id: number | null, name: string | null) {
	return id === null ? null : { id, name: name ?? `Client ${id}` };
}

function summary(row: CampaignSummaryRow, viewer: Viewer) {
	const access = viewer.isAdmin ? "admin" : (row.access ?? "viewer");
	return {
		id: row.id,
		name: row.name,
		metadata: row.metadata ?? {},
		status: row.status,
		client: clientRef(row.client_id, row.client_name),
		access,
		options: row.options,
		totalVotes: row.total_votes,
		uniqueVoters: row.unique_voters,
		lastVoteAt: toIso(row.last_vote_at),
	};
}

async function handleList(viewer: Viewer): Promise<Response> {
	const [list, clientIds] = await Promise.all([listCampaigns(viewer), managedClientIds(viewer)]);
	return json({
		viewer,
		canManage: clientIds === null || clientIds.length > 0,
		campaigns: list.map((row) => summary(row, viewer)),
		generatedAt: new Date().toISOString(),
	});
}

type OptionMetricsRow = {
	id: number;
	title: string;
	metadata: unknown;
	votes: number;
	last_vote_at: unknown;
};

type TotalsRow = {
	total_votes: number;
	unique_voters: number;
	votes_last_24h: number;
	votes_last_7d: number;
	undated_votes: number;
	first_vote_at: unknown;
	last_vote_at: unknown;
};

async function handleDetail(viewer: Viewer, campaignId: number): Promise<Response> {
	const found = await campaignAccess(viewer, campaignId);
	if (!found) return notLinked();
	const { campaign, access } = found;

	const [options, [totals], daily, breadth] = await Promise.all([
		rows<OptionMetricsRow>(sql()`
			SELECT o.id, o.title, o.metadata,
				COUNT(v.user_id)::int AS votes,
				MAX(v.created_at) AS last_vote_at
			FROM options o
			LEFT JOIN votes v ON v.option_id = o.id
			WHERE o.campaign_id = ${campaignId}
			GROUP BY o.id
			ORDER BY o.position, o.id
		`),
		// An aggregate without GROUP BY always returns exactly one row.
		rows<TotalsRow>(sql()`
			SELECT
				COUNT(v.user_id)::int AS total_votes,
				COUNT(DISTINCT v.user_id)::int AS unique_voters,
				COUNT(*) FILTER (WHERE v.created_at >= now() - interval '24 hours')::int AS votes_last_24h,
				COUNT(*) FILTER (WHERE v.created_at >= now() - interval '7 days')::int AS votes_last_7d,
				COUNT(*) FILTER (WHERE v.created_at IS NULL)::int AS undated_votes,
				MIN(v.created_at) AS first_vote_at,
				MAX(v.created_at) AS last_vote_at
			FROM options o
			JOIN votes v ON v.option_id = o.id
			WHERE o.campaign_id = ${campaignId}
		`),
		// One row per UTC day for the last DAILY_WINDOW_DAYS days, zero-filled.
		rows<{ date: string; votes: number }>(sql()`
			SELECT to_char(d.day, 'YYYY-MM-DD') AS date, COUNT(cv.user_id)::int AS votes
			FROM generate_series(
				(now() AT TIME ZONE 'UTC')::date - ${DAILY_WINDOW_DAYS - 1}::int,
				(now() AT TIME ZONE 'UTC')::date,
				interval '1 day'
			) AS d(day)
			LEFT JOIN (
				SELECT v.user_id, (v.created_at AT TIME ZONE 'UTC')::date AS day
				FROM votes v
				JOIN options o ON o.id = v.option_id
				WHERE o.campaign_id = ${campaignId} AND v.created_at IS NOT NULL
			) AS cv ON cv.day = d.day::date
			GROUP BY d.day
			ORDER BY d.day
		`),
		// How many options each voter backed: 1 option, 2 options, …
		rows<{ picks: number; voters: number }>(sql()`
			SELECT per_voter.picks, COUNT(*)::int AS voters
			FROM (
				SELECT v.user_id, COUNT(*)::int AS picks
				FROM votes v
				JOIN options o ON o.id = v.option_id
				WHERE o.campaign_id = ${campaignId}
				GROUP BY v.user_id
			) AS per_voter
			GROUP BY per_voter.picks
			ORDER BY per_voter.picks
		`),
	]);

	const totalVotes = totals?.total_votes ?? 0;
	const uniqueVoters = totals?.unique_voters ?? 0;
	return json({
		viewer,
		access,
		permissions: { exportVotes: canExportVotes(access) },
		campaign: {
			id: campaign.id,
			name: campaign.name,
			metadata: campaign.metadata ?? {},
			status: campaign.status,
			participation: campaign.participation,
			client: clientRef(campaign.client_id, campaign.client_name),
		},
		totals: {
			totalVotes,
			uniqueVoters,
			// Voters can pick several options (one vote each), so this is >= 1.
			votesPerVoter: uniqueVoters > 0 ? totalVotes / uniqueVoters : 0,
			votesLast24h: totals?.votes_last_24h ?? 0,
			votesLast7d: totals?.votes_last_7d ?? 0,
			undatedVotes: totals?.undated_votes ?? 0,
			firstVoteAt: toIso(totals?.first_vote_at),
			lastVoteAt: toIso(totals?.last_vote_at),
		},
		options: options.map((option) => ({
			id: option.id,
			title: option.title,
			metadata: option.metadata ?? {},
			votes: option.votes,
			// Share of all votes cast in the campaign.
			share: totalVotes > 0 ? option.votes / totalVotes : 0,
			// Share of voters who picked this option (adds up to more than 100%
			// when voters pick several options).
			voterShare: uniqueVoters > 0 ? option.votes / uniqueVoters : 0,
			lastVoteAt: toIso(option.last_vote_at),
		})),
		breadth,
		daily,
		dailyTimeZone: "UTC",
		generatedAt: new Date().toISOString(),
	});
}

function csvField(value: string | number | null): string {
	const text = value === null ? "" : String(value);
	// Quote every field, and defuse values a spreadsheet would run as a formula.
	const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
	return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Every vote in the campaign, oldest first. Voter ids are replaced with a
 * pseudonym derived from the campaign and the id, so rows from the same voter
 * can be grouped without exposing the id stored in their browser, and the
 * same voter can't be matched across campaigns.
 */
async function handleExport(viewer: Viewer, campaignId: number): Promise<Response> {
	const found = await campaignAccess(viewer, campaignId);
	if (!found) return notLinked();
	if (!canExportVotes(found.access)) {
		return errorResponse(
			403,
			"export_not_allowed",
			"Your access to this client doesn't include the vote-level export. Ask an administrator for analyst access.",
		);
	}
	const votes = await rows<{ created_at: unknown; option_id: number; title: string; voter: string }>(sql()`
		SELECT v.created_at, o.id AS option_id, o.title,
			substr(encode(sha256(convert_to(${String(campaignId)}::text || ':' || v.user_id, 'UTF8')), 'hex'), 1, 16) AS voter
		FROM votes v
		JOIN options o ON o.id = v.option_id
		WHERE o.campaign_id = ${campaignId}
		ORDER BY v.created_at NULLS FIRST, o.id, voter
	`);
	const header = ["Voted at (UTC)", "Option id", "Option", "Voter"];
	const lines = [
		header.map(csvField).join(","),
		...votes.map((vote) =>
			[toIso(vote.created_at), vote.option_id, vote.title, vote.voter].map(csvField).join(","),
		),
	];
	return new Response(`${lines.join("\r\n")}\r\n`, {
		status: 200,
		headers: {
			...privateNoStore,
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="campaign-${campaignId}-votes.csv"`,
		},
	});
}

function notLinked(): Response {
	return errorResponse(404, "campaign_not_found", "No campaign with that id is linked to your account.");
}

export default async (req: Request, context: Context): Promise<Response> => {
	if (req.method !== "GET") {
		return new Response(JSON.stringify({ error: "method_not_allowed", message: "Use GET." }), {
			status: 405,
			headers: { ...privateNoStore, "Content-Type": "application/json", Allow: "GET" },
		});
	}
	try {
		const viewer = await currentViewer(context, { verifyAdmin: true });
		if (!viewer) {
			return errorResponse(401, "unauthorized", "Log in to see campaign results.");
		}

		const rawId = context.params?.campaignId;
		if (rawId === undefined) return await handleList(viewer);
		const campaignId = parseId(rawId);
		if (campaignId === null) {
			return errorResponse(400, "invalid_campaign_id", "The campaign id must be a positive integer.");
		}
		const isExport = new URL(req.url).pathname.replace(/\/+$/, "").endsWith("/export");
		return isExport ? await handleExport(viewer, campaignId) : await handleDetail(viewer, campaignId);
	} catch (error) {
		if (error instanceof IdentityUnavailable) return errorResponse(503, "identity_unavailable", error.message);
		console.error("dashboard API error", error);
		return errorResponse(500, "internal_error", "Something went wrong while loading the results.");
	}
};

export const config: Config = {
	path: [
		"/api/dashboard/campaigns",
		"/api/dashboard/campaigns/:campaignId",
		"/api/dashboard/campaigns/:campaignId/export",
	],
};
