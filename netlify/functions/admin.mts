// Campaign workspace API for managers and platform administrators.
// Every request re-checks the role against the Identity admin API, so a
// demoted or deleted admin loses access at once. Requests that change data
// must come from this site (Origin check) and send JSON, which blocks
// cross-site form posts riding on the session cookie.
//
// Client workspaces and who can see them:
//   GET    /api/admin/clients                          All clients for admins; managed clients for managers
//   POST   /api/admin/clients                          { name, contactEmail?, notes? }
//   GET    /api/admin/clients/<id>                     A client, its campaigns and its members
//   PATCH  /api/admin/clients/<id>                     { name?, contactEmail?, notes? }
//   DELETE /api/admin/clients/<id>                     Only once it has no campaigns
//   PUT    /api/admin/clients/<id>/members/<userId>    { access: "viewer" | "analyst" | "manager" }
//   DELETE /api/admin/clients/<id>/members/<userId>
//
// Campaigns and their options:
//   GET    /api/admin/campaigns                        Campaigns the requester may manage
//   POST   /api/admin/campaigns                        { clientId, name, status?, participation?, metadata?, options? }
//   GET    /api/admin/campaigns/<id>                   A campaign with its options and vote counts
//   PATCH  /api/admin/campaigns/<id>                   { name?, status?, participation?, metadata? }
//   DELETE /api/admin/campaigns/<id>                   Deletes its options and votes too
//   POST   /api/admin/campaigns/<id>/duplicate         Copy as a new draft (options, no votes)
//   POST   /api/admin/campaigns/<id>/reset-votes       Delete every vote in the campaign
//   POST   /api/admin/campaigns/<id>/options           { title, metadata? }
//   PUT    /api/admin/campaigns/<id>/options/order     { optionIds: [...] } every option, in the new order
//   PATCH  /api/admin/campaigns/<id>/options/<optId>   { title?, metadata? }
//   DELETE /api/admin/campaigns/<id>/options/<optId>   Deletes its votes too
//
// People (Netlify Identity users):
//   GET    /api/admin/users                            Every user, with roles and client access
//   POST   /api/admin/users                            Invite: { email, name?, isAdmin?, clientId?, access? }
//   PATCH  /api/admin/users/<userId>                   { isAdmin }
//   DELETE /api/admin/users/<userId>                   Deletes the account and its client access
//   POST   /api/admin/users/<userId>/resend-invite     For invites that haven't been accepted
import { type User, admin, getIdentityConfig } from "@netlify/identity";
import type { Config, Context } from "@netlify/functions";
import {
	ACCESS_LEVELS,
	ADMIN_ROLE,
	type AccessLevel,
	CAMPAIGN_STATUSES,
	type CampaignStatus,
	type Participation,
	type Viewer,
	campaignAccess,
	canManageCampaign,
	currentViewer,
	errorResponse,
	json,
	managedClientIds,
	parseId,
	pgErrorCode,
	rolesOf,
	rows,
	sql,
	toIso,
} from "../lib/access.mts";
import { makePollInvite } from "../lib/poll-invites.mts";
import { IdentityUnavailable } from "../lib/identity-session.mts";

const MAX_NAME = 200;
const MAX_TITLE = 300;
const MAX_NOTES = 4000;
const MAX_METADATA_BYTES = 16_384;
const MAX_OPTIONS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const UNIQUE_VIOLATION = "23505";
const FOREIGN_KEY_VIOLATION = "23503";

class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}

const notFound = (what: string) => new HttpError(404, `${what}_not_found`, `That ${what} doesn't exist.`);

// Input validation ------------------------------------------------------------

type Body = Record<string, unknown>;

async function readBody(req: Request): Promise<Body> {
	if (!(req.headers.get("content-type") ?? "").includes("application/json")) {
		throw new HttpError(415, "json_required", "Send the request body as JSON.");
	}
	let body: unknown;
	try {
		body = await req.json();
	} catch {
		throw new HttpError(400, "invalid_json", "The request body isn't valid JSON.");
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		throw new HttpError(400, "invalid_body", "The request body must be a JSON object.");
	}
	return body as Body;
}

function text(body: Body, key: string, label: string, max: number, { required = false } = {}): string | undefined {
	const value = body[key];
	if (value === undefined || value === null) {
		if (required) throw new HttpError(400, `invalid_${key}`, `${label} is required.`);
		return undefined;
	}
	if (typeof value !== "string") throw new HttpError(400, `invalid_${key}`, `${label} must be text.`);
	const trimmed = value.trim();
	if (required && trimmed === "") throw new HttpError(400, `invalid_${key}`, `${label} can't be empty.`);
	if (trimmed.length > max) {
		throw new HttpError(400, `invalid_${key}`, `${label} can be at most ${max} characters.`);
	}
	return trimmed;
}

function optionalEmail(body: Body, key: string, label: string): string | null | undefined {
	const value = text(body, key, label, 254);
	if (value === undefined) return body[key] === null ? null : undefined;
	if (value === "") return null;
	if (!EMAIL.test(value)) throw new HttpError(400, `invalid_${key}`, `${label} must be an email address.`);
	return value;
}

function metadata(value: unknown, label = "Metadata"): string {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new HttpError(400, "invalid_metadata", `${label} must be a JSON object.`);
	}
	const serialised = JSON.stringify(value);
	if (new TextEncoder().encode(serialised).length > MAX_METADATA_BYTES) {
		throw new HttpError(400, "invalid_metadata", `${label} can be at most ${MAX_METADATA_BYTES / 1024} KB.`);
	}
	return serialised;
}

function status(value: unknown): CampaignStatus {
	if (typeof value === "string" && (CAMPAIGN_STATUSES as readonly string[]).includes(value)) {
		return value as CampaignStatus;
	}
	throw new HttpError(400, "invalid_status", `Status must be one of: ${CAMPAIGN_STATUSES.join(", ")}.`);
}

function participation(value: unknown): Participation {
	if (value === "public" || value === "invite") return value;
	throw new HttpError(400, "invalid_participation", "Choose public links or invitation-only participation.");
}

function access(value: unknown): AccessLevel {
	if (typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value)) {
		return value as AccessLevel;
	}
	throw new HttpError(400, "invalid_access", `Access must be one of: ${ACCESS_LEVELS.join(", ")}.`);
}

function idParam(raw: string | undefined, what: string): number {
	const id = parseId(raw);
	if (id === null) throw notFound(what);
	return id;
}

function userIdParam(raw: string | undefined): string {
	if (!raw || !UUID.test(raw)) throw notFound("user");
	return raw.toLowerCase();
}

/** Refuses writes that don't come from a page on this site. */
function assertSameOrigin(req: Request) {
	const origin = req.headers.get("origin");
	let originHost: string | null = null;
	try {
		originHost = origin ? new URL(origin).host : null;
	} catch {
		originHost = null;
	}
	const hosts = new Set(
		[new URL(req.url).host, req.headers.get("host"), req.headers.get("x-forwarded-host")].filter(
			(host): host is string => Boolean(host),
		),
	);
	if (!originHost || !hosts.has(originHost)) {
		throw new HttpError(403, "cross_origin", "This request must come from the admin portal on this site.");
	}
}

// Identity users ---------------------------------------------------------------

type PersonStatus = "active" | "invited" | "unconfirmed";

function personStatus(user: User): PersonStatus {
	if (user.confirmedAt) return "active";
	return user.invitedAt ? "invited" : "unconfirmed";
}

async function listAllUsers(): Promise<User[]> {
	const perPage = 200;
	const all: User[] = [];
	for (let page = 1; page <= 50; page++) {
		const batch = await admin.listUsers({ page, perPage });
		all.push(...batch);
		if (batch.length < perPage) break;
	}
	return all;
}

async function findUser(userId: string): Promise<User> {
	try {
		return await admin.getUser(userId);
	} catch (error) {
		if ((error as { status?: number }).status === 404) throw notFound("user");
		throw error;
	}
}

/** Sends a Netlify Identity invite email (or re-sends one) and returns the user. */
async function sendInvite(email: string, name?: string): Promise<User> {
	const config = getIdentityConfig();
	if (!config?.url || !config.token) {
		throw new HttpError(503, "identity_unavailable", "Netlify Identity isn't available on this deploy.");
	}
	const response = await fetch(`${config.url.replace(/\/+$/, "")}/invite`, {
		method: "POST",
		headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ email, ...(name ? { data: { full_name: name } } : {}) }),
	});
	const body = (await response.json().catch(() => ({}))) as { id?: string; msg?: string; error_description?: string };
	if (!response.ok || !body.id) {
		const message = body.msg ?? body.error_description ?? `Identity returned ${response.status}.`;
		if (response.status === 422 || /already been registered/i.test(message)) {
			throw new HttpError(409, "user_exists", "Someone with that email address already has an account.");
		}
		if (response.status === 429) {
			throw new HttpError(429, "rate_limited", "Too many invite emails were sent recently. Try again in a few minutes.");
		}
		throw new HttpError(502, "invite_failed", `The invite couldn't be sent: ${message}`);
	}
	return admin.getUser(body.id);
}

async function setAdminRole(user: User, makeAdmin: boolean): Promise<User> {
	const app = (user.appMetadata ?? {}) as Record<string, unknown>;
	const roles = new Set(
		(Array.isArray(app.roles) ? app.roles : []).filter((role): role is string => typeof role === "string"),
	);
	if (makeAdmin) roles.add(ADMIN_ROLE);
	else roles.delete(ADMIN_ROLE);
	const update: Record<string, unknown> = { roles: [...roles] };
	const authorization = app.authorization as { roles?: unknown } | undefined;
	if (!makeAdmin && authorization && Array.isArray(authorization.roles)) {
		update.authorization = {
			...authorization,
			roles: authorization.roles.filter((role) => role !== ADMIN_ROLE),
		};
	}
	return admin.updateUser(user.id, { app_metadata: update });
}

type MembershipRow = { client_id: number; client_name: string; user_id: string; access: AccessLevel; created_at: unknown };

function person(user: User, memberships: MembershipRow[]) {
	return {
		id: user.id,
		email: user.email ?? null,
		name: user.name ?? null,
		status: personStatus(user),
		isAdmin: rolesOf(user).has(ADMIN_ROLE),
		roles: [...rolesOf(user)],
		createdAt: user.createdAt ?? null,
		invitedAt: user.invitedAt ?? null,
		lastSignInAt: user.lastSignInAt ?? null,
		memberships: memberships
			.filter((m) => m.user_id === user.id.toLowerCase())
			.map((m) => ({ clientId: m.client_id, clientName: m.client_name, access: m.access })),
	};
}

async function membershipsFor(userId?: string): Promise<MembershipRow[]> {
	return userId
		? rows<MembershipRow>(sql()`
			SELECT m.client_id, c.name AS client_name, m.user_id, m.access, m.created_at
			FROM client_members m JOIN clients c ON c.id = m.client_id
			WHERE m.user_id = ${userId}
			ORDER BY c.name
		`)
		: rows<MembershipRow>(sql()`
			SELECT m.client_id, c.name AS client_name, m.user_id, m.access, m.created_at
			FROM client_members m JOIN clients c ON c.id = m.client_id
			ORDER BY c.name
		`);
}

async function listUsers(): Promise<Response> {
	const [users, memberships, clients] = await Promise.all([
		listAllUsers(),
		membershipsFor(),
		rows<{ id: number; name: string }>(sql()`SELECT id, name FROM clients ORDER BY name`),
	]);
	users.sort((a, b) => (a.email ?? "").localeCompare(b.email ?? ""));
	return json({ users: users.map((user) => person(user, memberships)), clients });
}

async function inviteUser(body: Body): Promise<Response> {
	const email = text(body, "email", "Email", 254, { required: true })!.toLowerCase();
	if (!EMAIL.test(email)) throw new HttpError(400, "invalid_email", "Enter a valid email address.");
	const name = text(body, "name", "Name", MAX_NAME) || undefined;
	const makeAdmin = body.isAdmin === true;
	const clientId = body.clientId === undefined || body.clientId === null ? null : parseId(body.clientId);
	if (body.clientId !== undefined && body.clientId !== null && clientId === null) throw notFound("client");
	const level = clientId === null ? null : access(body.access ?? "viewer");
	if (clientId !== null) await getClientRow(clientId);

	let user = await sendInvite(email, name);
	if (makeAdmin) user = await setAdminRole(user, true);
	if (clientId !== null && level) await upsertMember(clientId, user.id.toLowerCase(), level);
	return json({ user: person(user, await membershipsFor(user.id.toLowerCase())) }, 201);
}

async function updateUser(viewer: Viewer, userId: string, body: Body): Promise<Response> {
	if (typeof body.isAdmin !== "boolean") {
		throw new HttpError(400, "invalid_is_admin", "isAdmin must be true or false.");
	}
	if (userId === viewer.id.toLowerCase() && !body.isAdmin) {
		throw new HttpError(409, "cannot_demote_self", "You can't remove your own admin role. Ask another admin.");
	}
	const user = await setAdminRole(await findUser(userId), body.isAdmin);
	return json({ user: person(user, await membershipsFor(userId)) });
}

async function deleteUser(viewer: Viewer, userId: string): Promise<Response> {
	if (userId === viewer.id.toLowerCase()) {
		throw new HttpError(409, "cannot_delete_self", "You can't delete your own account here.");
	}
	await findUser(userId);
	await admin.deleteUser(userId);
	await sql()`DELETE FROM client_members WHERE user_id = ${userId}`;
	return json({ deleted: userId });
}

async function resendInvite(userId: string): Promise<Response> {
	const user = await findUser(userId);
	if (user.confirmedAt) {
		throw new HttpError(409, "already_active", "This person has already accepted their invite.");
	}
	if (!user.email) throw new HttpError(409, "no_email", "This account has no email address.");
	try {
		await sendInvite(user.email, user.name);
	} catch (error) {
		// An unconfirmed user reported as "registered" means Identity treats the
		// account as signed up rather than invited.
		if (error instanceof HttpError && error.code === "user_exists") {
			throw new HttpError(409, "cannot_resend", "Identity couldn't resend this invite. Delete the account and invite them again.");
		}
		throw error;
	}
	return json({ user: person(await findUser(userId), await membershipsFor(userId)) });
}

// Clients ------------------------------------------------------------------------

type ClientRow = { id: number; name: string; contact_email: string | null; notes: string; created_at: unknown };

function client(row: ClientRow) {
	return {
		id: row.id,
		name: row.name,
		contactEmail: row.contact_email,
		notes: row.notes,
		createdAt: toIso(row.created_at),
	};
}

async function getClientRow(clientId: number): Promise<ClientRow> {
	const [row] = await rows<ClientRow>(sql()`
		SELECT id, name, contact_email, notes, created_at FROM clients WHERE id = ${clientId}
	`);
	if (!row) throw notFound("client");
	return row;
}

function nameTaken(error: unknown): never {
	if (pgErrorCode(error) === UNIQUE_VIOLATION) {
		throw new HttpError(409, "client_name_taken", "A client with that name already exists.");
	}
	throw error;
}

async function listClients(): Promise<Response> {
	const list = await rows<ClientRow & { campaigns: number; live_campaigns: number; members: number; total_votes: number }>(sql()`
		SELECT cl.id, cl.name, cl.contact_email, cl.notes, cl.created_at,
			(SELECT COUNT(*)::int FROM campaigns c WHERE c.client_id = cl.id) AS campaigns,
			(SELECT COUNT(*)::int FROM campaigns c WHERE c.client_id = cl.id AND c.status = 'live') AS live_campaigns,
			(SELECT COUNT(*)::int FROM client_members m WHERE m.client_id = cl.id) AS members,
			(SELECT COUNT(*)::int FROM votes v JOIN options o ON o.id = v.option_id
				JOIN campaigns c ON c.id = o.campaign_id WHERE c.client_id = cl.id) AS total_votes
		FROM clients cl
		ORDER BY cl.name
	`);
	const [unassigned] = await rows<{ count: number }>(sql()`
		SELECT COUNT(*)::int AS count FROM campaigns WHERE client_id IS NULL
	`);
	return json({
		clients: list.map((row) => ({
			...client(row),
			campaigns: row.campaigns,
			liveCampaigns: row.live_campaigns,
			members: row.members,
			totalVotes: row.total_votes,
		})),
		unassignedCampaigns: unassigned?.count ?? 0,
	});
}

async function createClient(body: Body): Promise<Response> {
	const name = text(body, "name", "Client name", MAX_NAME, { required: true })!;
	const contactEmail = optionalEmail(body, "contactEmail", "Contact email") ?? null;
	const notes = text(body, "notes", "Notes", MAX_NOTES) ?? "";
	const [row] = await rows<ClientRow>(
		sql()`
			INSERT INTO clients (name, contact_email, notes) VALUES (${name}, ${contactEmail}, ${notes})
			RETURNING id, name, contact_email, notes, created_at
		`,
	).catch(nameTaken);
	return json({ client: client(row) }, 201);
}

async function getClient(clientId: number): Promise<Response> {
	const row = await getClientRow(clientId);
	const [campaigns, members, users] = await Promise.all([
		campaignSummaries([clientId]),
		rows<MembershipRow>(sql()`
			SELECT m.client_id, '' AS client_name, m.user_id, m.access, m.created_at
			FROM client_members m WHERE m.client_id = ${clientId}
			ORDER BY m.created_at
		`),
		listAllUsers(),
	]);
	const byId = new Map(users.map((user) => [user.id.toLowerCase(), user]));
	return json({
		client: client(row),
		campaigns,
		members: members.map((member) => {
			const user = byId.get(member.user_id);
			return {
				userId: member.user_id,
				email: user?.email ?? null,
				name: user?.name ?? null,
				// A member whose Identity account was deleted elsewhere.
				status: user ? personStatus(user) : "missing",
				isAdmin: user ? rolesOf(user).has(ADMIN_ROLE) : false,
				access: member.access,
				addedAt: toIso(member.created_at),
			};
		}),
		// People who could be given access, for the "add member" picker.
		people: users
			.filter((user) => !members.some((member) => member.user_id === user.id.toLowerCase()))
			.map((user) => ({ id: user.id, email: user.email ?? null, name: user.name ?? null }))
			.sort((a, b) => (a.email ?? "").localeCompare(b.email ?? "")),
	});
}

async function updateClient(clientId: number, body: Body): Promise<Response> {
	const current = await getClientRow(clientId);
	const name = text(body, "name", "Client name", MAX_NAME, { required: body.name !== undefined }) ?? current.name;
	const email = optionalEmail(body, "contactEmail", "Contact email");
	const contactEmail = email === undefined ? current.contact_email : email;
	const notes = text(body, "notes", "Notes", MAX_NOTES) ?? current.notes;
	const [row] = await rows<ClientRow>(
		sql()`
			UPDATE clients SET name = ${name}, contact_email = ${contactEmail}, notes = ${notes}
			WHERE id = ${clientId}
			RETURNING id, name, contact_email, notes, created_at
		`,
	).catch(nameTaken);
	return json({ client: client(row) });
}

async function deleteClient(clientId: number): Promise<Response> {
	await getClientRow(clientId);
	const [count] = await rows<{ campaigns: number }>(sql()`
		SELECT COUNT(*)::int AS campaigns FROM campaigns WHERE client_id = ${clientId}
	`);
	if ((count?.campaigns ?? 0) > 0) {
		throw new HttpError(409, "client_has_campaigns", "Move or delete this client's campaigns before deleting the client.");
	}
	try {
		await sql()`DELETE FROM clients WHERE id = ${clientId}`;
	} catch (error) {
		if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
			throw new HttpError(409, "client_has_campaigns", "Move or delete this client's campaigns before deleting the client.");
		}
		throw error;
	}
	return json({ deleted: clientId });
}

async function upsertMember(clientId: number, userId: string, level: AccessLevel) {
	await sql()`
		INSERT INTO client_members (client_id, user_id, access) VALUES (${clientId}, ${userId}, ${level})
		ON CONFLICT (client_id, user_id) DO UPDATE SET access = EXCLUDED.access
	`;
}

async function putMember(clientId: number, userId: string, body: Body): Promise<Response> {
	const level = access(body.access);
	await getClientRow(clientId);
	await findUser(userId);
	await upsertMember(clientId, userId, level);
	return json({ member: { clientId, userId, access: level } });
}

async function deleteMember(clientId: number, userId: string): Promise<Response> {
	const removed = await rows<unknown>(sql()`
		DELETE FROM client_members WHERE client_id = ${clientId} AND user_id = ${userId} RETURNING user_id
	`);
	if (removed.length === 0) throw notFound("member");
	return json({ deleted: { clientId, userId } });
}

// Campaigns --------------------------------------------------------------------

type SummaryRow = {
	id: number;
	name: string;
	status: CampaignStatus;
	metadata: unknown;
	client_id: number | null;
	client_name: string | null;
	created_at: unknown;
	options: number;
	total_votes: number;
	unique_voters: number;
	last_vote_at: unknown;
};

async function campaignSummaries(clientIds: number[] | null = null) {
	const scope = clientIds === null ? null : JSON.stringify(clientIds);
	const list = await rows<SummaryRow>(sql()`
		SELECT c.id, c.name, c.status, c.metadata, c.client_id, cl.name AS client_name, c.created_at,
			(SELECT COUNT(*)::int FROM options oc WHERE oc.campaign_id = c.id) AS options,
			COUNT(v.user_id)::int AS total_votes,
			COUNT(DISTINCT v.user_id)::int AS unique_voters,
			MAX(v.created_at) AS last_vote_at
		FROM campaigns c
		LEFT JOIN clients cl ON cl.id = c.client_id
		LEFT JOIN options o ON o.campaign_id = c.id
		LEFT JOIN votes v ON v.option_id = o.id
		WHERE ${scope}::jsonb IS NULL OR c.client_id IN (
			SELECT value::int FROM jsonb_array_elements_text(${scope}::jsonb)
		)
		GROUP BY c.id, cl.name
		ORDER BY c.id DESC
	`);
	return list.map((row) => ({
		id: row.id,
		name: row.name,
		status: row.status,
		metadata: row.metadata ?? {},
		client: row.client_id === null ? null : { id: row.client_id, name: row.client_name ?? "" },
		createdAt: toIso(row.created_at),
		options: row.options,
		totalVotes: row.total_votes,
		uniqueVoters: row.unique_voters,
		lastVoteAt: toIso(row.last_vote_at),
	}));
}

async function assertCampaign(campaignId: number) {
	const [row] = await rows<{ id: number }>(sql()`SELECT id FROM campaigns WHERE id = ${campaignId}`);
	if (!row) throw notFound("campaign");
}

async function getCampaign(campaignId: number): Promise<Response> {
	const [campaign] = await rows<{
		id: number;
		name: string;
		status: CampaignStatus;
		participation: Participation;
		metadata: unknown;
		client_id: number | null;
		client_name: string | null;
		created_at: unknown;
	}>(sql()`
		SELECT c.id, c.name, c.status, c.participation, c.metadata, c.client_id, cl.name AS client_name, c.created_at
		FROM campaigns c LEFT JOIN clients cl ON cl.id = c.client_id
		WHERE c.id = ${campaignId}
	`);
	if (!campaign) throw notFound("campaign");
	const [options, [invites]] = await Promise.all([
		rows<{ id: number; title: string; metadata: unknown; position: number; votes: number }>(sql()`
			SELECT o.id, o.title, o.metadata, o.position, COUNT(v.user_id)::int AS votes
			FROM options o LEFT JOIN votes v ON v.option_id = o.id
			WHERE o.campaign_id = ${campaignId}
			GROUP BY o.id
			ORDER BY o.position, o.id
		`),
		rows<{ unused: number; used: number }>(sql()`
			SELECT COUNT(*) FILTER (WHERE i.used_at IS NULL AND i.revision = c.invite_revision)::int AS unused,
				COUNT(*) FILTER (WHERE i.used_at IS NOT NULL)::int AS used
			FROM poll_invites i JOIN campaigns c ON c.id = i.campaign_id WHERE i.campaign_id = ${campaignId}
		`),
	]);
	return json({
		campaign: {
			id: campaign.id,
			name: campaign.name,
			status: campaign.status,
			participation: campaign.participation,
			metadata: campaign.metadata ?? {},
			client: campaign.client_id === null ? null : { id: campaign.client_id, name: campaign.client_name ?? "" },
			createdAt: toIso(campaign.created_at),
		},
		options: options.map((option) => ({ ...option, metadata: option.metadata ?? {} })),
		totalVotes: options.reduce((sum, option) => sum + option.votes, 0),
		invites,
	});
}

function clientMissing(error: unknown): never {
	if (pgErrorCode(error) === FOREIGN_KEY_VIOLATION) {
		throw new HttpError(400, "client_not_found", "That client doesn't exist.");
	}
	throw error;
}

async function createCampaign(body: Body, clientIds: number[] | null): Promise<Response> {
	const clientId = parseId(body.clientId);
	if (clientId === null) throw new HttpError(400, "invalid_client_id", "Choose a client for this campaign.");
	if (clientIds && !clientIds.includes(clientId)) throw notFound("client");
	const name = text(body, "name", "Campaign question", MAX_NAME, { required: true })!;
	const campaignStatus = body.status === undefined ? "draft" : status(body.status);
	const mode = body.participation === undefined ? "invite" : participation(body.participation);
	const meta = body.metadata === undefined ? "{}" : metadata(body.metadata, "Campaign settings");
	const rawOptions = body.options === undefined ? [] : body.options;
	if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS) {
		throw new HttpError(400, "invalid_options", `Options must be a list of at most ${MAX_OPTIONS}.`);
	}
	const options = rawOptions.map((raw, index) => {
		const option = (raw && typeof raw === "object" ? raw : {}) as Body;
		return {
			title: text(option, "title", `Option ${index + 1}`, MAX_TITLE, { required: true })!,
			metadata: JSON.parse(option.metadata === undefined ? "{}" : metadata(option.metadata, `Option ${index + 1} details`)),
		};
	});

	// One statement, so the campaign and its options are created together.
	const [created] = await rows<{ id: number }>(
		sql()`
			WITH new_campaign AS (
				INSERT INTO campaigns (client_id, name, status, metadata, participation)
				VALUES (${clientId}, ${name}, ${campaignStatus}, ${meta}::jsonb, ${mode})
				RETURNING id
			), new_options AS (
				INSERT INTO options (campaign_id, title, metadata, position)
				SELECT new_campaign.id, item.value->>'title', item.value->'metadata', (item.ordinality - 1)::int
				FROM new_campaign, jsonb_array_elements(${JSON.stringify(options)}::jsonb) WITH ORDINALITY AS item(value, ordinality)
				RETURNING id
			)
			SELECT id FROM new_campaign
		`,
	).catch(clientMissing);
	return getCampaign(created.id).then(async (response) => json(await response.json(), 201));
}

async function updateCampaign(campaignId: number, body: Body): Promise<Response> {
	await assertCampaign(campaignId);
	const name = body.name === undefined ? null : text(body, "name", "Campaign question", MAX_NAME, { required: true })!;
	if (body.clientId !== undefined) {
		throw new HttpError(400, "client_is_fixed", "A poll cannot be moved to another client workspace.");
	}
	const campaignStatus = body.status === undefined ? null : status(body.status);
	const mode = body.participation === undefined ? null : participation(body.participation);
	const meta = body.metadata === undefined ? null : metadata(body.metadata, "Campaign settings");
	await sql()`
		UPDATE campaigns SET
			name = COALESCE(${name}::text, name),
			status = COALESCE(${campaignStatus}::text, status),
			metadata = COALESCE(${meta}::jsonb, metadata),
			invite_revision = invite_revision + CASE WHEN ${mode}::text = 'public' AND participation = 'invite' THEN 1 ELSE 0 END,
			participation = COALESCE(${mode}::text, participation)
		WHERE id = ${campaignId}
	`;
	return getCampaign(campaignId);
}

async function deleteCampaign(campaignId: number): Promise<Response> {
	const removed = await rows<unknown>(sql()`DELETE FROM campaigns WHERE id = ${campaignId} RETURNING id`);
	if (removed.length === 0) throw notFound("campaign");
	return json({ deleted: campaignId });
}

async function duplicateCampaign(campaignId: number, body: Body): Promise<Response> {
	await assertCampaign(campaignId);
	const name = text(body, "name", "Campaign question", MAX_NAME) || null;
	const [created] = await rows<{ id: number }>(sql()`
		WITH source AS (
			SELECT id, client_id, name, metadata FROM campaigns WHERE id = ${campaignId}
		), copy AS (
			INSERT INTO campaigns (client_id, name, status, metadata)
			SELECT client_id, COALESCE(${name}::text, left('Copy of ' || name, ${MAX_NAME}::int)), 'draft', metadata - 'demo'
			FROM source
			RETURNING id
		), copied_options AS (
			INSERT INTO options (campaign_id, title, metadata, position)
			SELECT copy.id, o.title, o.metadata, o.position
			FROM copy, options o
			WHERE o.campaign_id = ${campaignId}
			RETURNING id
		)
		SELECT id FROM copy
	`);
	return getCampaign(created.id).then(async (response) => json(await response.json(), 201));
}

async function createPollInvites(campaignId: number, body: Body): Promise<Response> {
	const count = parseId(body.count);
	if (count === null || count > 100) {
		throw new HttpError(400, "invalid_invite_count", "Generate between 1 and 100 invitation links at a time.");
	}
	const invites = await Promise.all(Array.from({ length: count }, makePollInvite));
	const inserts = invites.map(({ id, digest }) => ({ id, digest }));
	const inserted = await rows<{ id: string }>(sql()`
		WITH eligible AS (
			SELECT id, invite_revision FROM campaigns WHERE id = ${campaignId} AND participation = 'invite' FOR SHARE
		)
		INSERT INTO poll_invites (id, campaign_id, revision, digest)
		SELECT item.id, eligible.id, eligible.invite_revision, item.digest
		FROM eligible CROSS JOIN jsonb_to_recordset(${JSON.stringify(inserts)}::jsonb) AS item(id uuid, digest text)
		RETURNING id
	`);
	if (inserted.length === 0) {
		throw new HttpError(409, "not_invite_only", "Switch this poll to invitation-only before generating links.");
	}
	return json({ codes: invites.map((invite) => invite.code) }, 201);
}

async function revokePollInvites(campaignId: number): Promise<Response> {
	const revoked = await rows<{ id: string }>(sql()`
		DELETE FROM poll_invites WHERE campaign_id = ${campaignId} AND used_at IS NULL RETURNING id
	`);
	return json({ revoked: revoked.length });
}

async function resetVotes(campaignId: number): Promise<Response> {
	await assertCampaign(campaignId);
	const removed = await rows<unknown>(sql()`
		DELETE FROM votes v USING options o
		WHERE v.option_id = o.id AND o.campaign_id = ${campaignId}
		RETURNING v.user_id
	`);
	return json({ deletedVotes: removed.length });
}

async function addOption(campaignId: number, body: Body): Promise<Response> {
	await assertCampaign(campaignId);
	const title = text(body, "title", "Option title", MAX_TITLE, { required: true })!;
	const meta = body.metadata === undefined ? "{}" : metadata(body.metadata, "Option details");
	const [count] = await rows<{ options: number }>(sql()`
		SELECT COUNT(*)::int AS options FROM options WHERE campaign_id = ${campaignId}
	`);
	if ((count?.options ?? 0) >= MAX_OPTIONS) {
		throw new HttpError(409, "too_many_options", `A campaign can have at most ${MAX_OPTIONS} options.`);
	}
	await sql()`
		INSERT INTO options (campaign_id, title, metadata, position)
		SELECT ${campaignId}, ${title}, ${meta}::jsonb,
			COALESCE((SELECT MAX(position) + 1 FROM options WHERE campaign_id = ${campaignId}), 0)
	`;
	return getCampaign(campaignId).then(async (response) => json(await response.json(), 201));
}

async function updateOption(campaignId: number, optionId: number, body: Body): Promise<Response> {
	const title = body.title === undefined ? null : text(body, "title", "Option title", MAX_TITLE, { required: true })!;
	const meta = body.metadata === undefined ? null : metadata(body.metadata, "Option details");
	const updated = await rows<unknown>(sql()`
		UPDATE options SET
			title = COALESCE(${title}::text, title),
			metadata = COALESCE(${meta}::jsonb, metadata)
		WHERE id = ${optionId} AND campaign_id = ${campaignId}
		RETURNING id
	`);
	if (updated.length === 0) throw notFound("option");
	return getCampaign(campaignId);
}

async function deleteOption(campaignId: number, optionId: number): Promise<Response> {
	const removed = await rows<unknown>(sql()`
		DELETE FROM options WHERE id = ${optionId} AND campaign_id = ${campaignId} RETURNING id
	`);
	if (removed.length === 0) throw notFound("option");
	return getCampaign(campaignId);
}

async function reorderOptions(campaignId: number, body: Body): Promise<Response> {
	await assertCampaign(campaignId);
	const ids = Array.isArray(body.optionIds) ? body.optionIds.map(parseId) : null;
	const current = await rows<{ id: number }>(sql()`SELECT id FROM options WHERE campaign_id = ${campaignId}`);
	const known = new Set(current.map((row) => row.id));
	if (
		!ids ||
		ids.length !== known.size ||
		new Set(ids).size !== ids.length ||
		ids.some((id) => id === null || !known.has(id))
	) {
		throw new HttpError(400, "invalid_order", "Send every option id in this campaign exactly once.");
	}
	await sql()`
		UPDATE options AS o SET position = (item.ordinality - 1)::int
		FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb) WITH ORDINALITY AS item(value, ordinality)
		WHERE o.campaign_id = ${campaignId} AND o.id = item.value::int
	`;
	return getCampaign(campaignId);
}

// Routing ----------------------------------------------------------------------

async function route(req: Request, viewer: Viewer): Promise<Response> {
	const path = new URL(req.url).pathname.replace(/^\/api\/admin\/?/, "").replace(/\/+$/, "");
	const parts = path.split("/").filter(Boolean).map((part) => {
		try {
			return decodeURIComponent(part);
		} catch {
			return part;
		}
	});
	const method = req.method;
	if (method !== "GET") assertSameOrigin(req);
	const body = () => readBody(req);
	const [resource, rawId, sub, rawSubId, extra] = parts;
	const unsupported = () => new HttpError(405, "method_not_allowed", `${method} isn't supported here.`);
	const clientIds = await managedClientIds(viewer);
	if (clientIds !== null) {
		if (clientIds.length === 0) {
			throw new HttpError(403, "manager_only", "Campaign management requires manager access to a client workspace.");
		}
		if (resource === "clients" && rawId === undefined && method === "GET") {
			const clients = await rows<{ id: number; name: string }>(sql()`
				SELECT id, name FROM clients
				WHERE id IN (SELECT value::int FROM jsonb_array_elements_text(${JSON.stringify(clientIds)}::jsonb))
				ORDER BY name
			`);
			return json({ clients, unassignedCampaigns: 0 });
		}
		if (resource !== "campaigns") throw new HttpError(403, "admin_only", "Only platform administrators can manage clients and accounts.");
	}

	if (resource === "clients") {
		if (rawId === undefined) {
			if (method === "GET") return listClients();
			if (method === "POST") return createClient(await body());
			throw unsupported();
		}
		const clientId = idParam(rawId, "client");
		if (sub === undefined) {
			if (method === "GET") return getClient(clientId);
			if (method === "PATCH") return updateClient(clientId, await body());
			if (method === "DELETE") return deleteClient(clientId);
			throw unsupported();
		}
		if (sub === "members" && rawSubId !== undefined && extra === undefined) {
			const userId = userIdParam(rawSubId);
			if (method === "PUT") return putMember(clientId, userId, await body());
			if (method === "DELETE") return deleteMember(clientId, userId);
			throw unsupported();
		}
	}

	if (resource === "campaigns") {
		if (rawId === undefined) {
			if (method === "GET") return json({ campaigns: await campaignSummaries(clientIds) });
			if (method === "POST") return createCampaign(await body(), clientIds);
			throw unsupported();
		}
		const campaignId = idParam(rawId, "campaign");
		if (clientIds !== null && !canManageCampaign((await campaignAccess(viewer, campaignId))?.access)) {
			throw notFound("campaign");
		}
		if (sub === undefined) {
			if (method === "GET") return getCampaign(campaignId);
			if (method === "PATCH") return updateCampaign(campaignId, await body());
			if (method === "DELETE") return deleteCampaign(campaignId);
			throw unsupported();
		}
		if (sub === "duplicate" && rawSubId === undefined && method === "POST") {
			return duplicateCampaign(campaignId, await body());
		}
		if (sub === "reset-votes" && rawSubId === undefined && method === "POST") return resetVotes(campaignId);
		if (sub === "invites" && rawSubId === undefined) {
			if (method === "POST") return createPollInvites(campaignId, await body());
			if (method === "DELETE") return revokePollInvites(campaignId);
			throw unsupported();
		}
		if (sub === "options" && extra === undefined) {
			if (rawSubId === undefined) {
				if (method === "POST") return addOption(campaignId, await body());
				throw unsupported();
			}
			if (rawSubId === "order") {
				if (method === "PUT") return reorderOptions(campaignId, await body());
				throw unsupported();
			}
			const optionId = idParam(rawSubId, "option");
			if (method === "PATCH") return updateOption(campaignId, optionId, await body());
			if (method === "DELETE") return deleteOption(campaignId, optionId);
			throw unsupported();
		}
	}

	if (resource === "users") {
		if (rawId === undefined) {
			if (method === "GET") return listUsers();
			if (method === "POST") return inviteUser(await body());
			throw unsupported();
		}
		const userId = userIdParam(rawId);
		if (sub === undefined) {
			if (method === "PATCH") return updateUser(viewer, userId, await body());
			if (method === "DELETE") return deleteUser(viewer, userId);
			throw unsupported();
		}
		if (sub === "resend-invite" && rawSubId === undefined && method === "POST") return resendInvite(userId);
	}

	throw new HttpError(404, "not_found", "There's no admin API route here.");
}

export default async (req: Request, context: Context): Promise<Response> => {
	try {
		const viewer = await currentViewer(context, { verifyAdmin: true });
		if (!viewer) return errorResponse(401, "unauthorized", "Log in to manage campaigns.");
		return await route(req, viewer);
	} catch (error) {
		if (error instanceof IdentityUnavailable) return errorResponse(503, "identity_unavailable", error.message);
		if (error instanceof HttpError) return errorResponse(error.status, error.code, error.message);
		console.error("admin API error", error);
		return errorResponse(500, "internal_error", "Something went wrong in the admin API.");
	}
};

export const config: Config = {
	path: "/api/admin/*",
};
