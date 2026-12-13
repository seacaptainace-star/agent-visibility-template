import type { Config, Context } from "@netlify/functions";
import { AuthError, login, logout, refreshSession, verifyRequestOrigin, type User } from "@netlify/identity";
import { errorResponse, json, rolesOf } from "../lib/access.mts";
import { accessCookie, IdentityUnavailable, readIdentityUser } from "../lib/identity-session.mts";

function session(user: User | null): Response {
	return json({ user: user ? { id: user.id, email: user.email, name: user.name, roles: [...rolesOf(user)] } : null });
}

async function renew(context: Context): Promise<Response> {
	const access = accessCookie(context);
	if (!access) return session(null);
	const user = await readIdentityUser(context, access);
	if (user) return session(user);
	if (!context.cookies.get("nf_refresh")) return session(null);
	const refreshed = await refreshSession();
	return session(refreshed ? await readIdentityUser(context, refreshed) : null);
}

export default async (request: Request, context: Context): Promise<Response> => {
	if (request.method !== "POST") return json({ error: "method_not_allowed", message: "Use POST." }, 405, { Allow: "POST" });
	try {
		verifyRequestOrigin(request);
	} catch {
		return errorResponse(403, "cross_origin", "Open the dashboard directly on this site to sign in.");
	}
	if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
		return errorResponse(415, "json_required", "Send the request body as JSON.");
	}
	const body = await request.json().catch(() => null) as Record<string, unknown> | null;
	try {
		if (body?.action === "renew") return await renew(context);
		if (body?.action === "logout") {
			await logout();
			return session(null);
		}
		if (body?.action !== "login" || typeof body.email !== "string" || typeof body.password !== "string" ||
			!body.email.trim() || !body.password || body.email.length > 254 || body.password.length > 1024) {
			return errorResponse(400, "invalid_request", "Enter your email and password.");
		}
		try {
			return session(await login(body.email.trim(), body.password));
		} catch (error) {
			if (error instanceof AuthError && (error.status === 400 || error.status === 401)) {
				return errorResponse(401, "invalid_credentials", "That email and password don't match an account.");
			}
			throw error;
		}
	} catch (error) {
		if (error instanceof AuthError && error.status === 429) {
			return errorResponse(429, "rate_limited", "Too many sign-in requests. Wait a moment and try again.");
		}
		return errorResponse(503, "identity_unavailable", new IdentityUnavailable().message);
	}
};

export const config: Config = { path: "/api/session" };
