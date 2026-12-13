// Client for the public voting API served by netlify/functions/votes.mts.
// The API never returns vote counts (they are only on the client dashboard),
// so nothing here can show running results to voters.

export interface Campaign {
	id: number;
	name: string;
	metadata: Record<string, unknown>;
	/**
	 * "live" accepts votes, "closed" doesn't, and "draft" is only returned to
	 * signed-in admins previewing the poll.
	 */
	status: "draft" | "live" | "closed";
	participation: "public" | "invite";
}

export interface PollOption {
	id: number;
	title: string;
	metadata: Record<string, unknown>;
}

export interface Poll {
	campaign: Campaign;
	options: PollOption[];
	/** Options in this campaign the requesting user has already voted for. */
	votedOptionIds: number[];
	preview: boolean;
	inviteUsed: boolean;
	generatedAt: string;
}

/**
 * The body of `POST /api/votes`. `(userId, optionId)` is the primary key of
 * the `votes` table, so the same pair can only ever be stored once.
 */
export interface VotePayload {
	campaignId: number;
	userId: string;
	optionId: number;
}

export interface VoteResult {
	vote: VotePayload;
}

export class VotesApiError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "VotesApiError";
		this.status = status;
		this.code = code;
	}
}

const ENDPOINT = "/api/votes";

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

async function readJson(response: Response): Promise<unknown> {
	const type = response.headers.get("content-type") ?? "";
	// Without the Netlify Function (for example under plain `vite`), the SPA
	// fallback answers /api/votes with index.html.
	if (!type.includes("application/json")) {
		throw new VotesApiError(
			response.status,
			"api_unavailable",
			"The voting API is not available on this deployment.",
		);
	}
	const body: unknown = await response.json();
	if (!response.ok) {
		const { error, message } = asRecord(body);
		throw new VotesApiError(
			response.status,
			typeof error === "string" ? error : "request_failed",
			typeof message === "string"
				? message
				: `The voting API returned ${response.status}.`,
		);
	}
	return body;
}

function parsePoll(value: unknown): Poll {
	const body = asRecord(value);
	const campaign = asRecord(body.campaign);
	if (typeof campaign.id !== "number" || !Array.isArray(body.options)) {
		throw new VotesApiError(
			200,
			"unexpected_response",
			"The voting API returned data in an unexpected format.",
		);
	}
	const options = body.options.map((raw): PollOption => {
		const option = asRecord(raw);
		return {
			id: Number(option.id),
			title: String(option.title ?? ""),
			metadata: asRecord(option.metadata),
		};
	});
	return {
		campaign: {
			id: campaign.id,
			name: String(campaign.name ?? ""),
			metadata: asRecord(campaign.metadata),
			participation: campaign.participation === "public" ? "public" : "invite",
			status:
				campaign.status === "draft" || campaign.status === "closed"
					? campaign.status
					: "live",
		},
		options,
		preview: body.preview === true,
		inviteUsed: body.inviteUsed === true,
		votedOptionIds: Array.isArray(body.votedOptionIds)
			? body.votedOptionIds.map(Number)
			: [],
		generatedAt:
			typeof body.generatedAt === "string"
				? body.generatedAt
				: new Date().toISOString(),
	};
}

/** `GET /api/votes`: the campaign, its options, and the user's own votes. */
export async function fetchPoll(
	campaignId: number,
	userId: string,
	signal?: AbortSignal,
	invite?: string | null,
): Promise<Poll> {
	const params = new URLSearchParams({
		campaignId: String(campaignId),
	});
	if (!invite) params.set("userId", userId);
	const response = await fetch(`${ENDPOINT}?${params}`, {
		headers: { Accept: "application/json", ...(invite ? { "X-Poll-Invite": invite } : {}) },
		cache: "no-store",
		signal,
	});
	return parsePoll(await readJson(response));
}

export async function fetchSample(signal?: AbortSignal): Promise<Campaign> {
	const response = await fetch(`${ENDPOINT}?sample=civic`, { cache: "no-store", signal });
	return parsePoll(await readJson(response)).campaign;
}

/** `POST /api/votes`: stores one vote for one option. */
export async function castVote(payload: VotePayload, invite?: string | null): Promise<VoteResult> {
	const response = await fetch(ENDPOINT, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json", ...(invite ? { "X-Poll-Invite": invite } : {}) },
		body: JSON.stringify({
			campaignId: payload.campaignId,
			...(invite ? {} : { userId: payload.userId }),
			optionId: payload.optionId,
		}),
	});
	await readJson(response);
	return { vote: payload };
}
