// Browser-side Netlify Identity helpers for the client dashboard.
//
// Clients log in with an email and password. Accounts are created by
// invitation (Netlify Identity sends the invite email), and the links in
// Identity's emails (invites, password resets, email confirmations) land on
// the site with a token in the URL hash. `useAuthCallback` processes those
// links on any page and hands the follow-up step (set a password) to the
// dashboard through `peekPendingFlow`.
import {
	type User,
	getUser,
	handleAuthCallback,
	onAuthChange,
} from "@netlify/identity";
import { useEffect, useRef, useState } from "react";

export type AuthState =
	| { status: "loading" }
	| { status: "ready"; user: User | null };

/** The signed-in Identity user, kept in sync with login, logout and refresh. */
export function useIdentityUser(): AuthState {
	const [state, setState] = useState<AuthState>({ status: "loading" });
	useEffect(() => {
		let active = true;
		getUser()
			.then((user) => {
				if (active) setState({ status: "ready", user });
			})
			.catch(() => {
				if (active) setState({ status: "ready", user: null });
			});
		const unsubscribe = onAuthChange((_event, user) => {
			if (active) setState({ status: "ready", user });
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
