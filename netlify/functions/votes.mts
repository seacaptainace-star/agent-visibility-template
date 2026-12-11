// Voting API backed by Netlify Database (the `campaigns`, `options` and `votes`
// tables defined in prisma/schema.prisma).
//
//   GET  /api/votes?campaignId=<id>               Campaign details and its options (no counts).
//   GET  /api/votes?campaignId=<id>&userId=<id>   Same, plus the options in it that user voted for.
//   POST /api/votes   Register one vote: { "campaignId": 1, "userId": "...", "optionId": 1 }
//
// This API is public, so it never returns vote counts, shares or totals:
// showing running results to voters would sway the votes still to come. The
// results are only available to signed-in clients through the dashboard API
// (netlify/functions/dashboard.mts).
//
// Every request is scoped to one campaign (one PR-firm client), so tallies and
// votes never cross from one client's campaign into another's: a vote is only
// accepted when the option belongs to the campaign named in the request.
//
// The `votes` primary key is (user_id, option_id), so the database itself
// rejects a second vote from the same user for the same option. That
// rejection is reported to the client as 409 Conflict.
//
// Campaigns have a status set in the admin portal:
//   draft   Not public: GET and POST answer 404, as for a missing campaign.
//           Signed-in admins can still GET it, to preview the poll.
//   live    Open for votes.
//   closed  The poll can still be viewed, but POST answers 403 campaign_closed.
import { getDatabase } from "@netlify/database";
import type { Config } from "@netlify/functions";
import { currentViewer } from "../lib/access.mts";

const MAX_USER_ID_LENGTH = 200;

// Postgres error codes raised by the constraints on the `votes` table.
const UNIQUE_VIOLATION = "23505"; // composite primary key (user_id, option_id)
const FOREIGN_KEY_VIOLATION = "23503"; // option_id does not exist in `options`

type CampaignRow = {
	id: number;
	name: string;
	metadata: unknown;
	status: "draft" | "live" | "closed";
};

type OptionRow = {
	id: number;
	title: string;
	metadata: unknown;
};

const noStore = { "Cache-Control": "no-store" };

// getDatabase() opens a new connection pool on every call, so create it once
// per function instance and reuse it across requests.
let connection: ReturnType<typeof getDatabase> | undefined;
function sql() {
	connection ??= getDatabase();
	return connection.sql;
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: noStore });
}

function errorResponse(status: number, error: string, message: string): Response {
	return json({ error, message }, status);
}

function parseUserId(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const userId = value.trim();
	if (userId.length === 0 || userId.length > MAX_USER_ID_LENGTH) return null;
	return userId;
}

// Parses an id for a Postgres SERIAL/INTEGER column (`campaigns.id`, `options.id`).
function parseId(value: unknown): number | null {
	const id = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return null;
	return id;
}

// The query builder wraps driver errors, so the Postgres error code can be on
// the error itself or on its `cause`.
function pgErrorCode(error: unknown): string | undefined {
	for (let current = error, depth = 0; current && depth < 5; depth++) {
		if (typeof current !== "object") return undefined;
		const { code, cause } = current as { code?: unknown; cause?: unknown };
		if (typeof code === "string") return code;
		current = cause;
	}
	return undefined;
}

async function getCampaign(campaignId: number): Promise<CampaignRow | undefined> {
	const [campaign] = (await sql()`
		SELECT id, name, metadata, status FROM campaigns WHERE id = ${campaignId}
	`) as CampaignRow[];
	return campaign;
}

// Options are always listed in the order set by the admin (position, then
// id), never by popularity, so the order itself doesn't hint at which option
// is ahead.
async function getOptions(campaignId: number): Promise<OptionRow[]> {
	return (await sql()`
		SELECT o.id, o.title, o.metadata
		FROM options o
		WHERE o.campaign_id = ${campaignId}
		ORDER BY o.position, o.id
	`) as OptionRow[];
}

/** Whether the request comes from a signed-in admin (for draft previews). */
async function isAdmin(): Promise<boolean> {
	try {
		return (await currentViewer({ verifyAdmin: true }))?.isAdmin ?? false;
	} catch {
		return false;
	}
}

const CAMPAIGN_ID_MESSAGE = "campaignId is required and must be a positive integer.";

async function handleGet(req: Request): Promise<Response> {
	const url = new URL(req.url);
	const campaignId = parseId(url.searchParams.get("campaignId"));
	if (campaignId === null) {
		return errorResponse(400, "invalid_campaign_id", CAMPAIGN_ID_MESSAGE);
	}
	const rawUserId = url.searchParams.get("userId");
	const userId = rawUserId === null ? null : parseUserId(rawUserId);
	if (rawUserId !== null && userId === null) {
		return errorResponse(
			400,
			"invalid_user_id",
			`userId must be a non-empty string of at most ${MAX_USER_ID_LENGTH} characters.`,
		);
	}

	const campaign = await getCampaign(campaignId);
	if (!campaign || (campaign.status === "draft" && !(await isAdmin()))) {
		return errorResponse(404, "campaign_not_found", `Campaign ${campaignId} does not exist.`);
	}
	const options = await getOptions(campaignId);

	let votedOptionIds: number[] | undefined;
	if (userId !== null) {
		const rows = (await sql()`
			SELECT v.option_id
			FROM votes v
			JOIN options o ON o.id = v.option_id
			WHERE v.user_id = ${userId} AND o.campaign_id = ${campaignId}
			ORDER BY v.option_id
		`) as { option_id: number }[];
		votedOptionIds = rows.map((row) => row.option_id);
	}

	return json({
		campaign,
		options,
		...(votedOptionIds ? { userId, votedOptionIds } : {}),
		generatedAt: new Date().toISOString(),
	});
}

async function handlePost(req: Request): Promise<Response> {
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		return errorResponse(400, "invalid_json", "Request body must be JSON.");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		return errorResponse(400, "invalid_body", 'Expected a JSON object: { "campaignId": 1, "userId": "...", "optionId": 1 }.');
	}

	const { campaignId: rawCampaignId, userId: rawUserId, optionId: rawOptionId } = body as Record<string, unknown>;
	const campaignId = parseId(rawCampaignId);
	if (campaignId === null) {
		return errorResponse(400, "invalid_campaign_id", CAMPAIGN_ID_MESSAGE);
	}
	const userId = parseUserId(rawUserId);
	if (userId === null) {
		return errorResponse(
			400,
			"invalid_user_id",
			`userId is required and must be a non-empty string of at most ${MAX_USER_ID_LENGTH} characters.`,
		);
	}
	const optionId = parseId(rawOptionId);
	if (optionId === null) {
		return errorResponse(400, "invalid_option_id", "optionId is required and must be a positive integer.");
	}

	const optionNotFound = () =>
		errorResponse(404, "option_not_found", `Option ${optionId} does not exist in campaign ${campaignId}.`);

	// The INSERT only produces a row when the option belongs to the requested
	// campaign and that campaign is live, so a vote can never land on another
	// client's option, or in a draft or closed poll.
	let inserted: unknown[];
	try {
		inserted = (await sql()`
			INSERT INTO votes (user_id, option_id)
			SELECT ${userId}, o.id FROM options o
			JOIN campaigns c ON c.id = o.campaign_id
			WHERE o.id = ${optionId} AND o.campaign_id = ${campaignId} AND c.status = 'live'
			RETURNING option_id
		`) as unknown[];
	} catch (error) {
		const code = pgErrorCode(error);
		if (code === UNIQUE_VIOLATION) {
			return errorResponse(409, "already_voted", `User has already voted for option ${optionId}.`);
		}
		// The option was deleted between the lookup and the insert.
		if (code === FOREIGN_KEY_VIOLATION) return optionNotFound();
		throw error;
	}
	if (inserted.length === 0) {
		const campaign = await getCampaign(campaignId);
		if (!campaign || campaign.status === "draft") {
			return errorResponse(404, "campaign_not_found", `Campaign ${campaignId} does not exist.`);
		}
		if (campaign.status === "closed") {
			return errorResponse(403, "campaign_closed", "Voting in this poll has closed.");
		}
		return optionNotFound();
	}

	// Only the vote itself is echoed back: no count for the option.
	return json({ vote: { campaignId, userId, optionId } }, 201);
}

export default async (req: Request): Promise<Response> => {
	try {
		if (req.method === "GET") return await handleGet(req);
		if (req.method === "POST") return await handlePost(req);
		return new Response(JSON.stringify({ error: "method_not_allowed", message: "Use GET or POST." }), {
			status: 405,
			headers: { ...noStore, "Content-Type": "application/json", Allow: "GET, POST" },
		});
	} catch (error) {
		console.error("votes API error", error);
		return errorResponse(500, "internal_error", "Something went wrong while processing votes.");
	}
};

export const config: Config = {
	path: "/api/votes",
};
