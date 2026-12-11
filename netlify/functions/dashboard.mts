// Client dashboard API: the full results of each campaign, for signed-in
// clients only. The public voting API (votes.mts) never returns counts; this
// is the only place they can be read.
//
//   GET /api/dashboard/campaigns        The campaigns the signed-in user can see, with headline numbers.
//   GET /api/dashboard/campaigns/<id>   Full metrics for one of those campaigns.
//
// Access is decided per request from the Netlify Identity session (the
// `nf_jwt` cookie set when the client logs in on /dashboard):
//
//   - A user with the `admin` role sees every campaign.
//   - Anyone else sees only the campaigns whose `manager_id` is their Identity
//     user id. Link a client to a campaign by setting campaigns.manager_id to
//     the account id shown on their dashboard.
//
// Not signed in -> 401. A campaign that doesn't exist and a campaign that
// belongs to someone else both return the same 404, so the API never reveals
// which campaign ids exist.
import { getDatabase } from "@netlify/database";
import { getUser, type User } from "@netlify/identity";
import type { Config, Context } from "@netlify/functions";

const ADMIN_ROLE = "admin";
// Number of days (including today, in UTC) covered by the votes-per-day series.
const DAILY_WINDOW_DAYS = 14;

// Results are per user and private: never let a shared cache keep them.
const privateNoStore = { "Cache-Control": "private, no-store", Vary: "Cookie" };

let connection: ReturnType<typeof getDatabase> | undefined;
function sql() {
	connection ??= getDatabase();
	return connection.sql;
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: privateNoStore });
}

function errorResponse(status: number, error: string, message: string): Response {
	return json({ error, message }, status);
}

function parseId(value: unknown): number | null {
	if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
	const id = Number(value);
	return Number.isSafeInteger(id) && id >= 1 && id <= 2_147_483_647 ? id : null;
}

/**
 * Roles are server-controlled (app_metadata), so a user can't grant them to
 * themselves. They are read from `app_metadata.roles`, where the Netlify UI
 * stores them, and from `app_metadata.authorization.roles`, the project's
 * configured roles path.
 */
function rolesOf(user: User): Set<string> {
	const roles = new Set<string>(user.roles ?? []);
	const authorization = (user.appMetadata as { authorization?: { roles?: unknown } } | undefined)
		?.authorization;
	if (Array.isArray(authorization?.roles)) {
		for (const role of authorization.roles) if (typeof role === "string") roles.add(role);
	}
	return roles;
}

type Viewer = { id: string; email: string | null; isAdmin: boolean };

function toViewer(user: User): Viewer {
	return { id: user.id, email: user.email ?? null, isAdmin: rolesOf(user).has(ADMIN_ROLE) };
}

type CampaignSummaryRow = {
	id: number;
	name: string;
	metadata: unknown;
	manager_id: string;
	options: number;
	total_votes: number;
	unique_voters: number;
	last_vote_at: string | null;
};

async function listCampaigns(viewer: Viewer): Promise<CampaignSummaryRow[]> {
	// Per-campaign aggregates are computed in subqueries so the option count and
	// the vote counts don't multiply each other through the joins.
	return viewer.isAdmin
		? ((await sql()`
			SELECT c.id, c.name, c.metadata, c.manager_id,
				(SELECT COUNT(*)::int FROM options oc WHERE oc.campaign_id = c.id) AS options,
				COUNT(v.user_id)::int AS total_votes,
				COUNT(DISTINCT v.user_id)::int AS unique_voters,
				MAX(v.created_at) AS last_vote_at
			FROM campaigns c
			LEFT JOIN options o ON o.campaign_id = c.id
			LEFT JOIN votes v ON v.option_id = o.id
			GROUP BY c.id
			ORDER BY c.id
		`) as CampaignSummaryRow[])
		: ((await sql()`
			SELECT c.id, c.name, c.metadata, c.manager_id,
				(SELECT COUNT(*)::int FROM options oc WHERE oc.campaign_id = c.id) AS options,
				COUNT(v.user_id)::int AS total_votes,
				COUNT(DISTINCT v.user_id)::int AS unique_voters,
				MAX(v.created_at) AS last_vote_at
			FROM campaigns c
			LEFT JOIN options o ON o.campaign_id = c.id
			LEFT JOIN votes v ON v.option_id = o.id
			WHERE c.manager_id = ${viewer.id}
			GROUP BY c.id
			ORDER BY c.id
		`) as CampaignSummaryRow[]);
}

function toIso(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	const date = value instanceof Date ? value : new Date(String(value));
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function summary(row: CampaignSummaryRow, viewer: Viewer) {
	return {
		id: row.id,
		name: row.name,
		metadata: row.metadata ?? {},
		// Only admins need to see who a campaign is assigned to.
		...(viewer.isAdmin ? { managerId: row.manager_id } : {}),
		options: row.options,
		totalVotes: row.total_votes,
		uniqueVoters: row.unique_voters,
		lastVoteAt: toIso(row.last_vote_at),
	};
}

async function handleList(viewer: Viewer): Promise<Response> {
	const rows = await listCampaigns(viewer);
	return json({
		viewer,
		campaigns: rows.map((row) => summary(row, viewer)),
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

/** Runs a query (the query builder returns a thenable) and types its rows. */
async function rows<T>(query: PromiseLike<unknown>): Promise<T[]> {
	return (await query) as T[];
}

async function handleDetail(viewer: Viewer, campaignId: number): Promise<Response> {
	const [campaign] = (await sql()`
		SELECT id, name, metadata, manager_id FROM campaigns WHERE id = ${campaignId}
	`) as { id: number; name: string; metadata: unknown; manager_id: string }[];
	if (!campaign || (!viewer.isAdmin && campaign.manager_id !== viewer.id)) {
		return errorResponse(404, "campaign_not_found", "No campaign with that id is linked to your account.");
	}

	const [options, [totals], daily] = await Promise.all([
		rows<OptionMetricsRow>(sql()`
			SELECT o.id, o.title, o.metadata,
				COUNT(v.user_id)::int AS votes,
				MAX(v.created_at) AS last_vote_at
			FROM options o
			LEFT JOIN votes v ON v.option_id = o.id
			WHERE o.campaign_id = ${campaignId}
			GROUP BY o.id
			ORDER BY o.id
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
	]);

	const totalVotes = totals?.total_votes ?? 0;
	const uniqueVoters = totals?.unique_voters ?? 0;
	return json({
		viewer,
		campaign: {
			id: campaign.id,
			name: campaign.name,
			metadata: campaign.metadata ?? {},
			...(viewer.isAdmin ? { managerId: campaign.manager_id } : {}),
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
		daily,
		dailyTimeZone: "UTC",
		generatedAt: new Date().toISOString(),
	});
}

export default async (req: Request, context: Context): Promise<Response> => {
	if (req.method !== "GET") {
		return new Response(JSON.stringify({ error: "method_not_allowed", message: "Use GET." }), {
			status: 405,
			headers: { ...privateNoStore, "Content-Type": "application/json", Allow: "GET" },
		});
	}
	try {
		const user = await getUser();
		if (!user) {
			return errorResponse(401, "unauthorized", "Log in to see campaign results.");
		}
		const viewer = toViewer(user);

		const rawId = context.params?.campaignId;
		if (rawId === undefined) return await handleList(viewer);
		const campaignId = parseId(rawId);
		if (campaignId === null) {
			return errorResponse(400, "invalid_campaign_id", "The campaign id must be a positive integer.");
		}
		return await handleDetail(viewer, campaignId);
	} catch (error) {
		console.error("dashboard API error", error);
		return errorResponse(500, "internal_error", "Something went wrong while loading the results.");
	}
};

export const config: Config = {
	path: ["/api/dashboard/campaigns", "/api/dashboard/campaigns/:campaignId"],
};
