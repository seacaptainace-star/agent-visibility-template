import type { Config, Context } from "@netlify/functions";
import {
	type CampaignStatus,
	type Participation,
	campaignAccess,
	canManageCampaign,
	currentViewer,
	errorResponse,
	json,
	parseId,
	pgErrorCode,
	rows,
	sql,
} from "../lib/access.mts";
import { inviteDigest } from "../lib/poll-invites.mts";
import { IdentityUnavailable } from "../lib/identity-session.mts";

const INVITE_HEADER = "X-Poll-Invite";
const INVITE_VOTER_PREFIX = "invite:";

type BallotRow = {
	id: number;
	name: string;
	metadata: unknown;
	status: CampaignStatus;
	participation: Participation;
	invite_id: string | null;
	invite_used: boolean;
};

const missing = () => errorResponse(404, "campaign_not_found", "This poll is unavailable. Check the link or contact the organizer.");
const closed = () => errorResponse(403, "campaign_closed", "Voting in this poll has closed.");
const used = () => errorResponse(409, "invite_used", "A response has already been recorded for this invitation.");

function pickMetadata(value: unknown, keys: readonly string[]): Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
	const object = value as Record<string, unknown>;
	return Object.fromEntries(keys.filter((key) => Object.hasOwn(object, key)).map((key) => [key, object[key]]));
}

function campaignMetadata(value: unknown) {
	const metadata = pickMetadata(value, ["client", "tagline", "accentColor", "logoUrl", "fontFamily", "disclosure", "jurisdiction", "branding"]);
	metadata.branding = pickMetadata(metadata.branding, ["name", "tagline", "accentColor", "logoUrl", "fontFamily"]);
	return metadata;
}

function optionMetadata(value: unknown) {
	const metadata = pickMetadata(value, ["description", "candidate", "policyTags", "branding"]);
	metadata.branding = pickMetadata(metadata.branding, ["color", "imageUrl", "imageAlt"]);
	return metadata;
}

function browserId(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const id = value.trim();
	return id && id.length <= 200 && !id.startsWith(INVITE_VOTER_PREFIX) ? id : null;
}

async function ballot(campaignId: number | null, digest: string | null): Promise<BallotRow | undefined> {
	const [campaign] = await rows<BallotRow>(sql()`
		SELECT c.id, c.name, c.metadata, c.status, c.participation,
			i.id AS invite_id, i.used_at IS NOT NULL AS invite_used
		FROM campaigns c
		LEFT JOIN poll_invites i ON i.campaign_id = c.id AND i.revision = c.invite_revision AND i.digest = ${digest}::text
		WHERE c.id = ${campaignId}::int OR (${campaignId}::int IS NULL AND c.civic_sample)
	`);
	return campaign;
}

async function canPreview(context: Context, campaignId: number): Promise<boolean> {
	const viewer = await currentViewer(context, { verifyAdmin: true });
	return viewer !== null && canManageCampaign((await campaignAccess(viewer, campaignId))?.access);
}

async function handleGet(req: Request, context: Context): Promise<Response> {
	const { searchParams } = new URL(req.url);
	const sample = searchParams.get("sample") === "civic";
	const campaignId = parseId(searchParams.get("campaignId"));
	if (!sample && campaignId === null) {
		return errorResponse(400, "invalid_campaign_id", "Enter a valid poll ID.");
	}
	const code = req.headers.get(INVITE_HEADER);
	const digest = await inviteDigest(code);
	if (code !== null && digest === null) return missing();
	const campaign = await ballot(sample ? null : campaignId, digest);
	if (!campaign) return missing();

	const isPublic = campaign.status !== "draft" && campaign.participation === "public" && code === null;
	const hasInvite = campaign.status !== "draft" && campaign.participation === "invite" && campaign.invite_id !== null;
	const preview = !isPublic && !hasInvite;
	if (preview && (code !== null || sample || !(await canPreview(context, campaign.id)))) return missing();

	const userId = isPublic ? browserId(searchParams.get("userId")) : null;
	const [options, votes] = await Promise.all([
		rows<{ id: number; title: string; metadata: unknown }>(sql()`
			SELECT id, title, metadata FROM options WHERE campaign_id = ${campaign.id} ORDER BY position, id
		`),
		userId === null ? [] : rows<{ option_id: number }>(sql()`
			SELECT v.option_id FROM votes v JOIN options o ON o.id = v.option_id
			WHERE v.user_id = ${userId} AND o.campaign_id = ${campaign.id} ORDER BY v.option_id
		`),
	]);
	return json({
		campaign: {
			id: campaign.id,
			name: campaign.name,
			metadata: campaignMetadata(campaign.metadata),
			status: campaign.status,
			participation: campaign.participation,
		},
		options: options.map((option) => ({ ...option, metadata: optionMetadata(option.metadata) })),
		preview,
		inviteUsed: hasInvite && campaign.invite_used,
		votedOptionIds: votes.map((vote) => vote.option_id),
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
		return errorResponse(400, "invalid_body", "Expected a JSON object.");
	}
	const payload = body as Record<string, unknown>;
	const campaignId = parseId(payload.campaignId);
	const optionId = parseId(payload.optionId);
	if (campaignId === null || optionId === null) return errorResponse(400, "invalid_id", "Choose a valid poll and response.");
	const code = req.headers.get(INVITE_HEADER);
	const digest = await inviteDigest(code);
	if (code !== null && digest === null) return missing();
	const userId = browserId(payload.userId);
	if (digest === null && userId === null) return errorResponse(400, "invalid_user_id", "A browser voter ID is required.");

	let inserted: unknown[];
	try {
		inserted = digest === null ? await rows(sql()`
			INSERT INTO votes (user_id, option_id)
			SELECT ${userId}, o.id FROM options o JOIN campaigns c ON c.id = o.campaign_id
			WHERE o.id = ${optionId} AND c.id = ${campaignId} AND c.status = 'live' AND c.participation = 'public'
			FOR SHARE OF c
			RETURNING option_id
		`) : await rows(sql()`
			WITH eligible AS (
				SELECT c.id, c.invite_revision FROM campaigns c JOIN options o ON o.campaign_id = c.id
				WHERE o.id = ${optionId} AND c.id = ${campaignId} AND c.status = 'live' AND c.participation = 'invite'
				FOR SHARE OF c
			), claim AS (
				UPDATE poll_invites i SET used_at = CURRENT_TIMESTAMP FROM eligible
				WHERE i.campaign_id = eligible.id AND i.revision = eligible.invite_revision
					AND i.digest = ${digest} AND i.used_at IS NULL
				RETURNING i.id
			)
			INSERT INTO votes (user_id, option_id)
			SELECT ${INVITE_VOTER_PREFIX}::text || id::text, ${optionId} FROM claim
			RETURNING option_id
		`);
	} catch (error) {
		const pgCode = pgErrorCode(error);
		if (pgCode === "23505" && digest === null) return errorResponse(409, "already_voted", "That response was already recorded.");
		if (pgCode !== "23503") throw error;
		inserted = [];
	}
	if (inserted.length > 0) return json({ vote: { campaignId, optionId } }, 201);

	const campaign = await ballot(campaignId, digest);
	if (!campaign || campaign.status === "draft") return missing();
	if (digest === null ? campaign.participation !== "public" : campaign.participation !== "invite" || !campaign.invite_id) {
		return missing();
	}
	if (campaign.status === "closed") return closed();
	if (campaign.invite_used) return used();
	return errorResponse(404, "option_not_found", "That response is no longer available for this poll.");
}

export default async (req: Request, context: Context): Promise<Response> => {
	try {
		if (req.method === "GET") return await handleGet(req, context);
		if (req.method === "POST") return await handlePost(req);
		return json({ error: "method_not_allowed", message: "Use GET or POST." }, 405, { Allow: "GET, POST" });
	} catch (error) {
		if (error instanceof IdentityUnavailable) return errorResponse(503, "identity_unavailable", error.message);
		console.error("votes API error", error);
		return errorResponse(500, "internal_error", "Something went wrong while processing responses.");
	}
};

export const config: Config = { path: "/api/votes" };
