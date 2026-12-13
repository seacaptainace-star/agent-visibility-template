// Shared server-side helpers for the login-protected APIs (dashboard.mts and
// admin.mts): database access, JSON responses, and deciding who the signed-in
// Netlify Identity user is and what they may see.
//
// Access model:
//   - Identity role `admin`: every client and campaign, plus the admin portal.
//   - Everyone else: only the campaigns of clients they are a member of
//     (`client_members`), at that membership's access level:
//       viewer   results, charts and the results CSV
//       analyst  everything a viewer gets, plus the vote-level export
//       manager  everything an analyst gets, plus management of that client's polls
import { getDatabase } from "@netlify/database";
import type { Context } from "@netlify/functions";
import { admin, type User } from "@netlify/identity";
import { IdentityUnavailable, readIdentityUser } from "./identity-session.mts";

export const ADMIN_ROLE = "admin";
export const ACCESS_LEVELS = ["viewer", "analyst", "manager"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const CAMPAIGN_STATUSES = ["draft", "live", "closed"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export type Participation = "public" | "invite";

// Per-user, private data: never let a shared cache keep it.
export const privateNoStore = { "Cache-Control": "private, no-store", Vary: "Cookie" };

// getDatabase() opens a new connection pool on every call, so create it once
// per function instance and reuse it across requests.
let connection: ReturnType<typeof getDatabase> | undefined;
export function sql() {
	connection ??= getDatabase();
	return connection.sql;
}

/** Runs a query (the query builder returns a thenable) and types its rows. */
export async function rows<T>(query: PromiseLike<unknown>): Promise<T[]> {
	return (await query) as T[];
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return Response.json(body, { status, headers: { ...privateNoStore, ...headers } });
}

export function errorResponse(status: number, error: string, message: string): Response {
	return json({ error, message }, status);
}

/** Parses an id for a Postgres SERIAL/INTEGER column. */
export function parseId(value: unknown): number | null {
	const id = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
	if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return null;
	return id;
}

export function toIso(value: unknown): string | null {
	if (value === null || value === undefined) return null;
	const date = value instanceof Date ? value : new Date(String(value));
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// The query builder wraps driver errors, so the Postgres error code can be on
// the error itself or on its `cause`.
export function pgErrorCode(error: unknown): string | undefined {
	for (let current = error, depth = 0; current && depth < 5; depth++) {
		if (typeof current !== "object") return undefined;
		const { code, cause } = current as { code?: unknown; cause?: unknown };
		if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
		current = cause;
	}
	return undefined;
}

/**
 * Roles are server-controlled (app_metadata), so a user can't grant them to
 * themselves. They are read from `app_metadata.roles`, where the Netlify UI
 * and the admin portal store them, and from `app_metadata.authorization.roles`.
 */
export function rolesOf(user: User): Set<string> {
	const roles = new Set<string>(user.roles ?? []);
	const authorization = (user.appMetadata as { authorization?: { roles?: unknown } } | undefined)
		?.authorization;
	if (Array.isArray(authorization?.roles)) {
		for (const role of authorization.roles) if (typeof role === "string") roles.add(role);
	}
	return roles;
}

export type Viewer = { id: string; email: string | null; isAdmin: boolean };

/**
 * The signed-in user, or null. When `verifyAdmin` is set and the session
 * claims the admin role, the role is confirmed against the Identity admin API,
 * so a demoted or deleted admin loses access immediately rather than when
 * their session token expires.
 */
export async function currentViewer(context: Context, { verifyAdmin = false } = {}): Promise<Viewer | null> {
	const user = await readIdentityUser(context);
	if (!user) return null;
	let isAdmin = rolesOf(user).has(ADMIN_ROLE);
	if (isAdmin && verifyAdmin) {
		try {
			isAdmin = rolesOf(await admin.getUser(user.id)).has(ADMIN_ROLE);
		} catch (error) {
			// A deleted user can't be confirmed: treat them as signed out.
			const status = (error as { status?: number }).status;
			if (status === 404) return null;
			throw new IdentityUnavailable();
		}
	}
	return { id: user.id, email: user.email ?? null, isAdmin };
}

/**
 * The viewer's access level for one campaign: "admin", a membership level, or
 * null when the campaign doesn't exist or isn't theirs (callers answer both
 * with the same 404, so the API never reveals which campaign ids exist).
 */
export async function campaignAccess(
	viewer: Viewer,
	campaignId: number,
): Promise<{ access: AccessLevel | "admin"; campaign: CampaignRow } | null> {
	const [campaign] = await rows<CampaignRow & { member_access: AccessLevel | null }>(sql()`
		SELECT c.id, c.name, c.metadata, c.status, c.participation, c.client_id, c.created_at,
			cl.name AS client_name, m.access AS member_access
		FROM campaigns c
		LEFT JOIN clients cl ON cl.id = c.client_id
		LEFT JOIN client_members m ON m.client_id = c.client_id AND m.user_id = ${viewer.id}
		WHERE c.id = ${campaignId}
	`);
	if (!campaign) return null;
	if (viewer.isAdmin) return { access: "admin", campaign };
	if (!campaign.member_access) return null;
	return { access: campaign.member_access, campaign };
}

export type CampaignRow = {
	id: number;
	name: string;
	metadata: unknown;
	status: CampaignStatus;
	participation: Participation;
	client_id: number | null;
	client_name: string | null;
	created_at: unknown;
};

/** Whether an access level may download vote-level data. */
export function canExportVotes(access: AccessLevel | "admin"): boolean {
	return access === "admin" || access === "analyst" || access === "manager";
}

export function canManageCampaign(access: AccessLevel | "admin" | null | undefined): boolean {
	return access === "admin" || access === "manager";
}

export async function managedClientIds(viewer: Viewer): Promise<number[] | null> {
	if (viewer.isAdmin) return null;
	const memberships = await rows<{ client_id: number }>(sql()`
		SELECT client_id FROM client_members WHERE user_id = ${viewer.id} AND access = 'manager'
	`);
	return memberships.map((membership) => membership.client_id);
}
