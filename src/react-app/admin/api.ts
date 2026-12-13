// Client for the admin portal API (netlify/functions/admin.mts). Every call
// needs a signed-in user; the server scopes managers to their clients' polls.
import {
	type CampaignStatus,
	type ClientRef,
	apiJson,
} from "../dashboard/api";

export type MemberAccess = "viewer" | "analyst" | "manager";
export type Participation = "public" | "invite";
export type PersonStatus = "active" | "invited" | "unconfirmed";

export interface AdminClient {
	id: number;
	name: string;
	contactEmail: string | null;
	notes: string;
	createdAt: string | null;
}

export interface AdminClientSummary extends AdminClient {
	campaigns: number;
	liveCampaigns: number;
	members: number;
	totalVotes: number;
}

export interface AdminCampaignSummary {
	id: number;
	name: string;
	status: CampaignStatus;
	metadata: Record<string, unknown>;
	client: ClientRef | null;
	createdAt: string | null;
	options: number;
	totalVotes: number;
	uniqueVoters: number;
	lastVoteAt: string | null;
}

export interface ClientMember {
	userId: string;
	email: string | null;
	name: string | null;
	status: PersonStatus | "missing";
	isAdmin: boolean;
	access: MemberAccess;
	addedAt: string | null;
}

export interface ClientDetail {
	client: AdminClient;
	campaigns: AdminCampaignSummary[];
	members: ClientMember[];
	people: { id: string; email: string | null; name: string | null }[];
}

export interface AdminOption {
	id: number;
	title: string;
	metadata: Record<string, unknown>;
	position: number;
	votes: number;
}

export interface CampaignConfig {
	campaign: {
		id: number;
		name: string;
		status: CampaignStatus;
		participation: Participation;
		metadata: Record<string, unknown>;
		client: ClientRef | null;
		createdAt: string | null;
	};
	options: AdminOption[];
	totalVotes: number;
	invites: { unused: number; used: number };
}

export interface Person {
	id: string;
	email: string | null;
	name: string | null;
	status: PersonStatus;
	isAdmin: boolean;
	roles: string[];
	createdAt: string | null;
	invitedAt: string | null;
	lastSignInAt: string | null;
	memberships: { clientId: number; clientName: string; access: MemberAccess }[];
}

const base = "/api/admin";
const get = <T>(path: string, signal?: AbortSignal) => apiJson<T>("GET", `${base}${path}`, { signal });
const send = <T>(method: string, path: string, body?: unknown) =>
	apiJson<T>(method, `${base}${path}`, { body: body ?? {} });

// Clients
export const fetchClients = (signal?: AbortSignal) =>
	get<{ clients: AdminClientSummary[]; unassignedCampaigns: number }>("/clients", signal);
export const createClient = (body: { name: string; contactEmail?: string; notes?: string }) =>
	send<{ client: AdminClient }>("POST", "/clients", body);
export const fetchClient = (id: number, signal?: AbortSignal) => get<ClientDetail>(`/clients/${id}`, signal);
export const updateClient = (id: number, body: Partial<{ name: string; contactEmail: string | null; notes: string }>) =>
	send<{ client: AdminClient }>("PATCH", `/clients/${id}`, body);
export const deleteClient = (id: number) => send<unknown>("DELETE", `/clients/${id}`);
export const setMemberAccess = (clientId: number, userId: string, access: MemberAccess) =>
	send<unknown>("PUT", `/clients/${clientId}/members/${encodeURIComponent(userId)}`, { access });
export const removeMember = (clientId: number, userId: string) =>
	send<unknown>("DELETE", `/clients/${clientId}/members/${encodeURIComponent(userId)}`);

// Campaigns
export const fetchAdminCampaigns = (signal?: AbortSignal) =>
	get<{ campaigns: AdminCampaignSummary[] }>("/campaigns", signal);
export const createCampaign = (body: {
	clientId: number;
	name: string;
	status?: CampaignStatus;
	participation?: Participation;
	metadata?: Record<string, unknown>;
	options?: { title: string; metadata?: Record<string, unknown> }[];
}) => send<CampaignConfig>("POST", "/campaigns", body);
export const fetchCampaignConfig = (id: number, signal?: AbortSignal) =>
	get<CampaignConfig>(`/campaigns/${id}`, signal);
export const updateCampaign = (
	id: number,
	body: Partial<{ name: string; status: CampaignStatus; participation: Participation; metadata: Record<string, unknown> }>,
) => send<CampaignConfig>("PATCH", `/campaigns/${id}`, body);
export const generatePollInvites = (id: number, count: number) =>
	send<{ codes: string[] }>("POST", `/campaigns/${id}/invites`, { count });
export const revokePollInvites = (id: number) =>
	send<{ revoked: number }>("DELETE", `/campaigns/${id}/invites`);
export const deleteCampaign = (id: number) => send<unknown>("DELETE", `/campaigns/${id}`);
export const duplicateCampaign = (id: number) => send<CampaignConfig>("POST", `/campaigns/${id}/duplicate`);
export const resetVotes = (id: number) => send<{ deletedVotes: number }>("POST", `/campaigns/${id}/reset-votes`);
export const addOption = (id: number, body: { title: string; metadata?: Record<string, unknown> }) =>
	send<CampaignConfig>("POST", `/campaigns/${id}/options`, body);
export const updateOption = (
	id: number,
	optionId: number,
	body: Partial<{ title: string; metadata: Record<string, unknown> }>,
) => send<CampaignConfig>("PATCH", `/campaigns/${id}/options/${optionId}`, body);
export const deleteOption = (id: number, optionId: number) =>
	send<CampaignConfig>("DELETE", `/campaigns/${id}/options/${optionId}`);
export const reorderOptions = (id: number, optionIds: number[]) =>
	send<CampaignConfig>("PUT", `/campaigns/${id}/options/order`, { optionIds });

// People
export const fetchPeople = (signal?: AbortSignal) =>
	get<{ users: Person[]; clients: ClientRef[] }>("/users", signal);
export const invitePerson = (body: {
	email: string;
	name?: string;
	isAdmin?: boolean;
	clientId?: number;
	access?: MemberAccess;
}) => send<{ user: Person }>("POST", "/users", body);
export const setAdmin = (userId: string, isAdmin: boolean) =>
	send<{ user: Person }>("PATCH", `/users/${encodeURIComponent(userId)}`, { isAdmin });
export const deletePerson = (userId: string) => send<unknown>("DELETE", `/users/${encodeURIComponent(userId)}`);
export const resendInvite = (userId: string) =>
	send<{ user: Person }>("POST", `/users/${encodeURIComponent(userId)}/resend-invite`);
