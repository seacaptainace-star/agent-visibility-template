import type { Context } from "@netlify/functions";
import { getIdentityConfig, type User } from "@netlify/identity";

export class IdentityUnavailable extends Error {
	constructor() {
		super("Sign-in is temporarily unavailable. Please try again shortly.");
	}
}

export function accessCookie(context: Context): string | undefined {
	return context.cookies.get("nf_jwt") || undefined;
}

function object(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? value as Record<string, unknown>
		: {};
}

export async function readIdentityUser(context: Context, access = accessCookie(context)): Promise<User | null> {
	if (!access) return null;
	const configured = getIdentityConfig()?.url;
	const site = context.site.url;
	if (!configured && !site) throw new IdentityUnavailable();
	const endpoint = configured
		? new URL(`${configured.replace(/\/+$/, "")}/user`)
		: new URL("/.netlify/identity/user", site);
	if (endpoint.protocol === "http:") endpoint.protocol = "https:";
	if (endpoint.protocol !== "https:") throw new IdentityUnavailable();
	try {
		const response = await fetch(endpoint, {
			headers: { Authorization: `Bearer ${access}`, Accept: "application/json" },
			redirect: "error",
			cache: "no-store",
			signal: AbortSignal.timeout(5000),
		});
		if (response.status === 401) return null;
		if (!response.ok) throw new IdentityUnavailable();
		const record = object(await response.json());
		if (typeof record.id !== "string" || !record.id) throw new IdentityUnavailable();
		const appMetadata = object(record.app_metadata);
		const userMetadata = object(record.user_metadata);
		const name = userMetadata.full_name ?? userMetadata.name;
		return {
			id: record.id,
			email: typeof record.email === "string" ? record.email : undefined,
			name: typeof name === "string" ? name : undefined,
			roles: Array.isArray(appMetadata.roles) ? appMetadata.roles.filter((role): role is string => typeof role === "string") : undefined,
			appMetadata,
		};
	} catch {
		throw new IdentityUnavailable();
	}
}
