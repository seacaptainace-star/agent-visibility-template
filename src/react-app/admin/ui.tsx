// Small building blocks shared by the admin portal's pages.
import { type ReactNode, useCallback, useRef, useState } from "react";
import { isSessionExpired } from "../dashboard/api";

export type Notice = { tone: "error" | "success" | "info"; text: string };

export function NoticeLine({ notice }: { notice: Notice | null }) {
	return (
		<p
			className={`db-notice${notice ? ` is-${notice.tone}` : ""}`}
			role={notice?.tone === "error" ? "alert" : "status"}
		>
			{notice?.text}
		</p>
	);
}

/**
 * Runs one mutation at a time and reports how it went. `busy` names the
 * action in flight, so only its button shows progress. A 401 reports the
 * session as expired.
 */
export function useAction(onExpired: () => void) {
	const [busy, setBusy] = useState<string | null>(null);
	const [notice, setNotice] = useState<Notice | null>(null);
	const busyRef = useRef<string | null>(null);
	const onExpiredRef = useRef(onExpired);
	onExpiredRef.current = onExpired;

	const run = useCallback(
		async <T,>(key: string, action: () => Promise<T>, success?: string): Promise<T | undefined> => {
			if (busyRef.current) return undefined;
			busyRef.current = key;
			setBusy(key);
			setNotice(null);
			try {
				const result = await action();
				if (success) setNotice({ tone: "success", text: success });
				return result;
			} catch (error) {
				if (isSessionExpired(error)) {
					onExpiredRef.current();
				} else {
					setNotice({
						tone: "error",
						text: error instanceof Error ? error.message : "Something went wrong.",
					});
				}
				return undefined;
			} finally {
				busyRef.current = null;
				setBusy(null);
			}
		},
		[],
	);

	return { busy, notice, setNotice, run };
}

export function Section({
	id,
	title,
	aside,
	children,
	tone,
}: {
	id: string;
	title: string;
	aside?: ReactNode;
	children: ReactNode;
	tone?: "danger";
}) {
	return (
		<section
			className={`db-section ad-panel${tone === "danger" ? " is-danger" : ""}`}
			aria-labelledby={id}
		>
			<div className="db-section-head">
				<h2 id={id}>{title}</h2>
				{aside}
			</div>
			{children}
		</section>
	);
}

export function formatDate(iso: string | null): string {
	if (!iso) return "–";
	return new Date(iso).toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
	});
}

export const ACCESS_LABELS = {
	viewer: "Viewer",
	analyst: "Analyst",
	manager: "Campaign manager",
} as const;

export const ACCESS_HELP = {
	viewer: "Results, charts and the results CSV",
	analyst: "Everything a viewer sees, plus the vote-level export",
	manager: "Create and manage polls, control participation, and export responses",
} as const;
