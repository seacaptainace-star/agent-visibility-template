// Browser-side Netlify Identity helpers for the client dashboard.
//
// Clients log in with an email and password. Accounts are created by
// invitation (Netlify Identity sends the invite email), and the links in
// Identity's emails (invites, password resets, email confirmations) land on
// the site with a token in the URL hash. `useAuthCallback` processes those
// links on any page and hands the follow-up step (set a password) to the
// dashboard through `peekPendingFlow`.
import {
	AUTH_EVENTS,
	type User,
	getUser,
	handleAuthCallback,
	logout,
	onAuthChange,
	refreshSession,
} from "@netlify/identity";
import { useEffect, useRef, useState } from "react";

export type AuthState =
	| { status: "loading" }
	| { status: "ready"; user: User | null };

// Session recovery -----------------------------------------------------------
//
// The access token (`nf_jwt`) lasts an hour and the Identity library refreshes
// it in the background. Two things make that refresh drop a session that is
// still perfectly good:
//
//   - Every open tab runs its own refresh timer, all due at the same moment.
//     Refresh tokens are single-use, so the tab that loses the race gets an
//     "invalid refresh token" error, and the library then deletes the shared
//     saved session. The winning tab hears about it as a logout.
//   - A refresh that fails for a moment (the laptop just woke up and the
//     network isn't back yet) deletes the saved session the same way.
//
// In both cases the auth cookies still hold a working token pair, so instead
// of treating a 401 or a logout event as final, the app tries to restore the
// session from them first. Only an explicit "Log out" ends the session at once.

const LOGOUT_MARKER = "app.identity.logout";
// How long a logout started in this browser counts as deliberate.
const LOGOUT_MARKER_MS = 60_000;
// Lets a refresh that is still in flight in another tab land first.
const SETTLE_MS = 1_500;

function hasCookie(name: string): boolean {
	return document.cookie.split("; ").some((pair) => pair.startsWith(`${name}=`));
}

function loggedOutOnPurpose(): boolean {
	try {
		const at = Number(localStorage.getItem(LOGOUT_MARKER));
		return Number.isFinite(at) && Date.now() - at < LOGOUT_MARKER_MS;
	} catch {
		return false;
	}
}

function waitUntilOnline(): Promise<void> {
	if (navigator.onLine) return Promise.resolve();
	return new Promise((resolve) => {
		window.addEventListener("online", () => resolve(), { once: true });
	});
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `task` while holding a lock shared by every tab of the site. */
async function withSessionLock<T>(task: () => Promise<T>): Promise<T> {
	const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
	if (!locks) return task();
	let result!: T;
	await locks.request("identity-session-recovery", async () => {
		result = await task();
	});
	return result;
}

async function restore(): Promise<User | null> {
	if (loggedOutOnPurpose()) return null;
	// Restoring while offline would fail, and a failed restore deletes the
	// auth cookies, so wait for the network instead.
	await waitUntilOnline();
	return withSessionLock(async () => {
		// Another tab may have refreshed or restored the session while this one
		// waited for the lock; then the saved session is already fresh again.
		await refreshSession().catch(() => null);
		// Uses the saved session if there is one, and otherwise rebuilds it from
		// the auth cookies (refreshing the token if it has expired).
		return getUser().catch(() => null);
	});
}

let restoring: Promise<User | null> | null = null;

/**
 * Brings back the session after a 401 or an unexpected logout: refreshes the
 * access token and, if the saved session was lost, rebuilds it from the auth
 * cookies. Resolves to the user, or null when there is no session to restore.
 * Concurrent callers share one attempt, and tabs take turns.
 */
export function recoverSession(): Promise<User | null> {
	restoring ??= restore().finally(() => {
		restoring = null;
	});
	return restoring;
}

/** Logs out here and in every other open tab. */
export async function signOut(): Promise<void> {
	try {
		localStorage.setItem(LOGOUT_MARKER, String(Date.now()));
	} catch {
		// Storage is unavailable: other tabs still notice the cookies are gone.
	}
	await logout();
}

/** The signed-in Identity user, kept in sync with login, logout and refresh. */
export function useIdentityUser(): AuthState {
	const [state, setState] = useState<AuthState>({ status: "loading" });
	useEffect(() => {
		let active = true;
		// Bumped by every auth event, so a slow recovery can't overwrite a newer
		// login or logout.
		let generation = 0;
		getUser()
			.then((user) => {
				if (active && generation === 0) setState({ status: "ready", user });
			})
			.catch(() => {
				if (active && generation === 0) setState({ status: "ready", user: null });
			});
		const unsubscribe = onAuthChange((event, user) => {
			if (!active) return;
			const current = ++generation;
			if (user) {
				if (event === AUTH_EVENTS.LOGIN) {
					try {
						localStorage.removeItem(LOGOUT_MARKER);
					} catch {
						// Nothing to clean up.
					}
				}
				setState({ status: "ready", user });
				return;
			}
			// A logout from this tab, or one made on purpose in another tab, is
			// final. Anything else is most likely a failed background refresh in
			// some tab while the cookies still hold a good session: keep showing
			// the user and try to restore it.
			if (loggedOutOnPurpose() || !hasCookie("nf_refresh")) {
				setState({ status: "ready", user: null });
				return;
			}
			void sleep(SETTLE_MS)
				.then(() => (hasCookie("nf_refresh") ? recoverSession() : null))
				.then((restored) => {
					if (active && current === generation) {
						setState({ status: "ready", user: restored });
					}
				});
		});
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);
	return state;
}

/** A step the user still has to finish after following a link from an email. */
export type PendingFlow =
	| { type: "invite"; token: string }
	| { type: "recovery" }
	| { type: "confirmed" }
	| { type: "error"; message: string };

let pendingFlow: PendingFlow | null = null;

/** The step left over from an email link, if any. */
export function peekPendingFlow(): PendingFlow | null {
	return pendingFlow;
}

/** Forgets the leftover step once the page that handles it has picked it up. */
export function clearPendingFlow(): void {
	pendingFlow = null;
}

const AUTH_HASH =
	/^#(confirmation_token|recovery_token|invite_token|email_change_token|access_token)=/;

// The link is processed once per page load, even when React runs the effect
// twice (StrictMode): a token can only be used once.
let callbackRun: Promise<void> | null = null;

function runAuthCallback(): Promise<void> {
	callbackRun ??= handleAuthCallback()
		.then((result) => {
			if (!result) return;
			if (result.type === "invite" && result.token) {
				pendingFlow = { type: "invite", token: result.token };
			} else if (result.type === "recovery") {
				pendingFlow = { type: "recovery" };
			} else {
				pendingFlow = { type: "confirmed" };
			}
		})
		.catch((error: unknown) => {
			pendingFlow = {
				type: "error",
				message:
					error instanceof Error ? error.message : "That link couldn't be used.",
			};
		});
	return callbackRun;
}

/**
 * Processes an Identity email link (`#invite_token=…` and friends) on page
 * load, then calls `onDone` so the app can open the dashboard. Returns true
 * while the link is being processed, so the page can hold its content back.
 */
export function useAuthCallback(onDone: () => void): boolean {
	const [processing, setProcessing] = useState(
		() => typeof window !== "undefined" && AUTH_HASH.test(window.location.hash),
	);
	const onDoneRef = useRef(onDone);
	onDoneRef.current = onDone;
	useEffect(() => {
		if (!processing) return;
		let active = true;
		void runAuthCallback().then(() => {
			if (!active) return;
			setProcessing(false);
			onDoneRef.current();
		});
		return () => {
			active = false;
		};
	}, [processing]);
	return processing;
}

export function displayName(user: User): string {
	return user.name || user.email || "your account";
}
