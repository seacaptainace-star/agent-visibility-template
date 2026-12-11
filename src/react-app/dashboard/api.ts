// Client for the login-protected dashboard API (netlify/functions/dashboard.mts).
// The Identity session cookie (`nf_jwt`) goes with every same-origin request,
// so these calls only need to handle the session having expired.
import { refreshSession } from "@netlify/identity";

export interface Viewer {
	id: string;
	email: string | null;
	isAdmin: boolean;
}

export interface CampaignSummary {
	id: number;
	name: string;
	metadata: Record<string, unknown>;
	/** Only sent to admins. */
	managerId?: string;
	options: number;
	totalVotes: number;
	uniqueVoters: number;
	lastVoteAt: string | null;
}

export interface CampaignList {
	viewer: Viewer;
	campaigns: CampaignSummary[];
	generatedAt: string;
}

export interface OptionMetrics {
	id: number;
	title: string;
	metadata: Record<string, unknown>;
	votes: number;
	/** Share of all votes in the campaign, 0–1. */
	share: number;
	/** Share of voters who picked this option, 0–1. */
	voterShare: number;
	lastVoteAt: string | null;
}

export interface CampaignMetrics {
	viewer: Viewer;
	campaign: {
		id: number;
		name: string;
		metadata: Record<string, unknown>;
		managerId?: string;
	};
	totals: {
		totalVotes: number;
		uniqueVoters: number;
		votesPerVoter: number;
		votesLast24h: number;
		votesLast7d: number;
		/** Votes cast before vote times were recorded. */
		undatedVotes: number;
		firstVoteAt: string | null;
		lastVoteAt: string | null;
	};
	options: OptionMetrics[];
	/** One entry per UTC day, oldest first, zero-filled. */
	daily: { date: string; votes: number }[];
	dailyTimeZone: string;
	generatedAt: string;
}

export class DashboardApiError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(status: number, code: string, message: string) {
		super(message);
		this.name = "DashboardApiError";
		this.status = status;
		this.code = code;
	}
}

async function request(path: string, signal?: AbortSignal): Promise<Response> {
	return fetch(path, {
		headers: { Accept: "application/json" },
		credentials: "same-origin",
		cache: "no-store",
		signal,
	});
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
	let response = await request(path, signal);
	// The access token lasts an hour. If it lapsed (e.g. the laptop slept),
	// refresh it once and retry before treating the user as logged out.
	if (response.status === 401 && (await refreshSession().catch(() => null))) {
		response = await request(path, signal);
	}
	const type = response.headers.get("content-type") ?? "";
	if (!type.includes("application/json")) {
		throw new DashboardApiError(
			response.status,
			"api_unavailable",
			"The dashboard API is not available on this deployment.",
		);
	}
	const body = (await response.json()) as Record<string, unknown>;
	if (!response.ok) {
		throw new DashboardApiError(
			response.status,
			typeof body.error === "string" ? body.error : "request_failed",
			typeof body.message === "string"
				? body.message
				: `The dashboard API returned ${response.status}.`,
		);
	}
	return body as T;
}

export function fetchCampaigns(signal?: AbortSignal): Promise<CampaignList> {
	return getJson<CampaignList>("/api/dashboard/campaigns", signal);
}

export function fetchCampaignMetrics(
	campaignId: number,
	signal?: AbortSignal,
): Promise<CampaignMetrics> {
	return getJson<CampaignMetrics>(
		`/api/dashboard/campaigns/${campaignId}`,
		signal,
	);
}
