// Client for the login-protected dashboard API (netlify/functions/dashboard.mts),
// plus the request helper the admin portal's client (../admin/api.ts) shares.
// The Identity session cookie (`nf_jwt`) goes with every same-origin request,
// so these calls only need to handle the session having expired.
import { recoverSession } from "../auth/session";

export interface Viewer {
	id: string;
	email: string | null;
	isAdmin: boolean;
}

export type CampaignStatus = "draft" | "live" | "closed";

/** "admin", or the viewer's membership level for the campaign's client. */
export type AccessLevel = "admin" | "viewer" | "analyst" | "manager";

export interface ClientRef {
	id: number;
	name: string;
}

export interface CampaignSummary {
	id: number;
	name: string;
	metadata: Record<string, unknown>;
	status: CampaignStatus;
	client: ClientRef | null;
	access: AccessLevel;
	options: number;
	totalVotes: number;
	uniqueVoters: number;
	lastVoteAt: string | null;
}

export interface CampaignList {
	viewer: Viewer;
	canManage: boolean;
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
	access: AccessLevel;
	permissions: { exportVotes: boolean };
	campaign: {
		id: number;
		name: string;
		metadata: Record<string, unknown>;
		status: CampaignStatus;
		participation: "public" | "invite";
		client: ClientRef | null;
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
	/** Voters grouped by how many options they backed, fewest first. */
	breadth: { picks: number; voters: number }[];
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

export function isSessionExpired(error: unknown): boolean {
	return error instanceof DashboardApiError && error.code === "session_expired";
}

async function isSessionChallenge(response: Response): Promise<boolean> {
	if (response.status !== 401 || !response.headers.get("content-type")?.includes("application/json")) return false;
	const body = await response.clone().json().catch(() => null);
	return body?.error === "unauthorized";
}

function send(method: string, path: string, body: unknown, signal?: AbortSignal) {
	return fetch(path, {
		method,
		headers: {
			Accept: "application/json",
			...(body === undefined ? {} : { "Content-Type": "application/json" }),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		credentials: "same-origin",
		cache: "no-store",
		signal,
	});
}

/**
 * Sends a request to one of the login-protected APIs and returns the response,
 * restoring the session and retrying once on a 401. Throws DashboardApiError
 * for errors.
 */
export async function apiFetch(
	method: string,
	path: string,
	{ body, signal }: { body?: unknown; signal?: AbortSignal } = {},
): Promise<Response> {
	let response = await send(method, path, body, signal);
	if (await isSessionChallenge(response)) {
		signal?.throwIfAborted();
		const user = await recoverSession();
		signal?.throwIfAborted();
		if (!user) throw new DashboardApiError(401, "session_expired", "Your session has ended. Sign in to continue.");
		response = await send(method, path, body, signal);
		if (await isSessionChallenge(response)) {
			throw new DashboardApiError(503, "session_unavailable", "You're signed in, but this request couldn't verify your session. Try again.");
		}
	}
	const type = response.headers.get("content-type") ?? "";
	if (!type.includes("application/json")) {
		if (response.ok) return response;
		throw new DashboardApiError(
			response.status,
			"api_unavailable",
			response.status === 401
				? "This request was blocked before the app could verify your session. Open the dashboard in its own tab and try again."
				: "The dashboard API is not available on this deployment.",
		);
	}
	if (!response.ok) {
		const error = (await response.json().catch(() => ({}))) as Record<string, unknown>;
		throw new DashboardApiError(
			response.status,
			typeof error.error === "string" ? error.error : "request_failed",
			typeof error.message === "string"
				? error.message
				: `The API returned ${response.status}.`,
		);
	}
	return response;
}

/** Like apiFetch, for JSON responses. */
export async function apiJson<T>(
	method: string,
	path: string,
	options: { body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
	const response = await apiFetch(method, path, options);
	if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
		throw new DashboardApiError(
			response.status,
			"api_unavailable",
			"The dashboard API is not available on this deployment.",
		);
	}
	return (await response.json()) as T;
}

function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
	return apiJson<T>("GET", path, { signal });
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

/** Downloads every vote in a campaign as CSV (analysts and admins only). */
export async function downloadVoteExport(campaignId: number): Promise<void> {
	const response = await apiFetch(
		"GET",
		`/api/dashboard/campaigns/${campaignId}/export`,
	);
	const url = URL.createObjectURL(await response.blob());
	const link = document.createElement("a");
	link.href = url;
	link.download = `campaign-${campaignId}-votes.csv`;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
