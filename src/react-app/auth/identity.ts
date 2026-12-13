import { handleAuthCallback, type User } from "@netlify/identity";
import { useEffect, useRef, useState } from "react";

export type PendingFlow =
	| { type: "invite"; token: string }
	| { type: "recovery" }
	| { type: "confirmed" }
	| { type: "error"; message: string };

let pendingFlow: PendingFlow | null = null;

export function peekPendingFlow(): PendingFlow | null {
	return pendingFlow;
}

export function clearPendingFlow(): void {
	pendingFlow = null;
}

const AUTH_HASH = /^#(confirmation_token|recovery_token|invite_token|email_change_token|access_token)=/;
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
				message: error instanceof Error ? error.message : "That link couldn't be used.",
			};
		});
	return callbackRun;
}

export function useAuthCallback(onDone: () => void): boolean {
	const [processing, setProcessing] = useState(() => typeof window !== "undefined" && AUTH_HASH.test(window.location.hash));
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
		return () => { active = false; };
	}, [processing]);
	return processing;
}

export function displayName(user: User): string {
	return user.name || user.email || "your account";
}
