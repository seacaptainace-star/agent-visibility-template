// Client for the voting API served by netlify/functions/votes.mts.

export interface Campaign {
	id: number;
	name: string;
	metadata: Record<string, unknown>;
}

export interface TallyOption {
	id: number;
	title: string;
	metadata: Record<string, unknown>;
	votes: number;
}

export interface Tallies {
	campaign: Campaign;
	options: TallyOption[];
	totalVotes: number;
	/** Options in this campaign the requesting user has already voted for. */
	votedOptionIds: number[];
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
	/** The option's vote count right after this vote was stored. */
	optionVotes: number;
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

function parseTallies(value: unknown): Tallies {
	const body = asRecord(value);
	const campaign = asRecord(body.campaign);
	if (typeof campaign.id !== "number" || !Array.isArray(body.options)) {
		throw new VotesApiError(
			200,
			"unexpected_response",
			"The voting API returned data in an unexpected format.",
		);
	}
	const options = body.options.map((raw): TallyOption => {
		const option = asRecord(raw);
		return {
			id: Number(option.id),
			title: String(option.title ?? ""),
			metadata: asRecord(option.metadata),
			votes: Number(option.votes) || 0,
		};
	});
	return {
		campaign: {
			id: campaign.id,
			name: String(campaign.name ?? ""),
			metadata: asRecord(campaign.metadata),
		},
		options,
		totalVotes:
			typeof body.totalVotes === "number"
				? body.totalVotes
				: options.reduce((sum, option) => sum + option.votes, 0),
		votedOptionIds: Array.isArray(body.votedOptionIds)
			? body.votedOptionIds.map(Number)
			: [],
		generatedAt:
			typeof body.generatedAt === "string"
				? body.generatedAt
				: new Date().toISOString(),
	};
}

/** `GET /api/votes`: the campaign, each option's tally, and the user's votes. */
export async function fetchTallies(
	campaignId: number,
	userId: string,
	signal?: AbortSignal,
): Promise<Tallies> {
	const params = new URLSearchParams({
		campaignId: String(campaignId),
		userId,
	});
	const response = await fetch(`${ENDPOINT}?${params}`, {
		headers: { Accept: "application/json" },
		cache: "no-store",
		signal,
	});
	return parseTallies(await readJson(response));
}

/** `POST /api/votes`: stores one vote for one option. */
export async function castVote(payload: VotePayload): Promise<VoteResult> {
	const response = await fetch(ENDPOINT, {
		method: "POST",
		headers: { "Content-Type": "application/json", Accept: "application/json" },
		body: JSON.stringify({
			campaignId: payload.campaignId,
			userId: payload.userId,
			optionId: payload.optionId,
		}),
	});
	const body = asRecord(await readJson(response));
	return {
		vote: payload,
		optionVotes: typeof body.optionVotes === "number" ? body.optionVotes : 0,
	};
}
