import { AuthError, type User } from "@netlify/identity";
import { useCallback, useEffect, useState } from "react";

export type AuthState =
	| { status: "loading" }
	| { status: "ready"; user: User | null }
	| { status: "unavailable"; message: string };

type SessionAction = { action: "renew" | "logout" } | { action: "login"; email: string; password: string };
const SESSION_EVENT = "civic-field:session";
const SESSION_STORAGE_KEY = "civic-field:session-changed";
let pending: Promise<unknown> = Promise.resolve();
let recovering: Promise<User | null> | null = null;

function serialize<T>(task: () => Promise<T>): Promise<T> {
	const run = pending.then(async () => navigator.locks ? await navigator.locks.request(SESSION_EVENT, task) : await task());
	pending = run.catch(() => undefined);
	return run;
}

async function sessionRequest(body: SessionAction): Promise<User | null> {
	let response: Response;
	try {
		response = await fetch("/api/session", {
			method: "POST",
			headers: { "Content-Type": "application/json", Accept: "application/json" },
			credentials: "same-origin",
			cache: "no-store",
			signal: AbortSignal.timeout(15000),
			body: JSON.stringify(body),
		});
	} catch {
		throw new AuthError("Couldn't connect to sign-in. Check your connection and try again.");
	}
	const result = await response.json().catch(() => null) as { user?: User | null; message?: unknown } | null;
	if (!response.ok) {
		const message = typeof result?.message === "string" ? result.message : "This deployment couldn't reach sign-in. Open the dashboard directly and try again.";
		throw new AuthError(message, result ? response.status : undefined);
	}
	if (!result || (result.user !== null && typeof result.user?.id !== "string")) {
		throw new AuthError("This deployment couldn't reach sign-in. Open the dashboard directly and try again.");
	}
	return result.user;
}

export function recoverSession(): Promise<User | null> {
	recovering ??= serialize(() => sessionRequest({ action: "renew" })).finally(() => { recovering = null; });
	return recovering;
}

function announce(user: User | null) {
	window.dispatchEvent(new CustomEvent(SESSION_EVENT, { detail: user }));
	try {
		window.localStorage.setItem(SESSION_STORAGE_KEY, `${user ? "login" : "logout"}:${Date.now()}`);
	} catch {
		return;
	}
}

export function signIn(email: string, password: string): Promise<void> {
	return serialize(async () => {
		const user = await sessionRequest({ action: "login", email, password });
		const confirmed = user ? await sessionRequest({ action: "renew" }) : null;
		if (!confirmed || confirmed.id !== user?.id) {
			throw new AuthError("This browser didn't keep your sign-in. Open the dashboard in its own tab and allow cookies for this site.");
		}
		announce(confirmed);
	});
}

export function signOut(): Promise<void> {
	return serialize(async () => {
		await sessionRequest({ action: "logout" });
		announce(null);
	});
}

export function inCrossSiteFrame(): boolean {
	try {
		return window.top !== null && window.top.location.origin !== window.location.origin;
	} catch {
		return true;
	}
}

export function useIdentityUser(enabled = true): AuthState & { retry: () => void } {
	const [state, setState] = useState<AuthState>({ status: "loading" });
	const [attempt, setAttempt] = useState(0);
	const retry = useCallback(() => {
		setState({ status: "loading" });
		setAttempt((current) => current + 1);
	}, []);
	useEffect(() => {
		if (!enabled) return;
		let active = true;
		let generation = 0;
		const load = () => {
			const current = ++generation;
			void recoverSession().then((user) => {
				if (active && current === generation) setState({ status: "ready", user });
			}).catch((error: unknown) => {
				if (active && current === generation) {
					setState({ status: "unavailable", message: error instanceof Error ? error.message : "Try signing in again shortly." });
				}
			});
		};
		const update = (event: Event) => {
			generation++;
			setState({ status: "ready", user: (event as CustomEvent<User | null>).detail });
		};
		const storage = (event: StorageEvent) => {
			if (event.key !== SESSION_STORAGE_KEY) return;
			if (event.newValue?.startsWith("logout:")) {
				generation++;
				setState({ status: "ready", user: null });
			} else {
				setState({ status: "loading" });
				load();
			}
		};
		window.addEventListener(SESSION_EVENT, update);
		window.addEventListener("storage", storage);
		load();
		return () => {
			active = false;
			window.removeEventListener(SESSION_EVENT, update);
			window.removeEventListener("storage", storage);
		};
	}, [attempt, enabled]);
	return { ...state, retry };
}
