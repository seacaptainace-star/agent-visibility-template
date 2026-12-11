// Pieces shared by the client dashboard and the admin portal.
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { type CampaignStatus, DashboardApiError } from "./api";

export function ErrorBlock({
	title,
	children,
	onRetry,
}: {
	title: string;
	children: ReactNode;
	onRetry?: () => void;
}) {
	return (
		<section className="db-error" role="alert">
			<h1 className="db-title">{title}</h1>
			<p>{children}</p>
			{onRetry && (
				<button type="button" className="db-button" onClick={onRetry}>
					Try again
				</button>
			)}
		</section>
	);
}

export function PageSkeleton() {
	return (
		<div className="db-skeleton" aria-busy="true" aria-label="Loading">
			<span className="db-shimmer" style={{ width: "8rem", height: "0.8rem" }} />
			<span className="db-shimmer" style={{ width: "70%", height: "2.4rem" }} />
			<span className="db-shimmer" style={{ width: "100%", height: "7rem" }} />
			<span className="db-shimmer" style={{ width: "100%", height: "14rem" }} />
		</div>
	);
}

const STATUS_LABELS: Record<CampaignStatus, string> = {
	draft: "Draft",
	live: "Live",
	closed: "Closed",
};

export function StatusBadge({ status }: { status: CampaignStatus }) {
	return (
		<span className={`db-badge is-${status}`}>
			{STATUS_LABELS[status] ?? status}
		</span>
	);
}

export function formatRelative(iso: string | null, empty = "No votes yet"): string {
	if (!iso) return empty;
	const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
	if (seconds < 60) return "Just now";
	const units: [number, Intl.RelativeTimeFormatUnit][] = [
		[60 * 60 * 24 * 365, "year"],
		[60 * 60 * 24 * 30, "month"],
		[60 * 60 * 24, "day"],
		[60 * 60, "hour"],
		[60, "minute"],
	];
	const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
	for (const [size, unit] of units) {
		if (seconds >= size) return format.format(-Math.floor(seconds / size), unit);
	}
	return "Just now";
}

export type Load<T> =
	| { status: "loading" }
	| { status: "ready"; data: T; refreshing: boolean; error: Error | null }
	| { status: "error"; error: Error };

/**
 * Loads `fetcher` once (and again on `reload`). A reload keeps the previous
 * data on screen; a 401 reports the session as expired. `replace` swaps in
 * data returned by a mutation without another round trip.
 */
export function useLoad<T>(
	fetcher: (signal: AbortSignal) => Promise<T>,
	onExpired: () => void,
) {
	const [state, setState] = useState<Load<T>>({ status: "loading" });
	const controller = useRef<AbortController | null>(null);
	const onExpiredRef = useRef(onExpired);
	onExpiredRef.current = onExpired;

	const load = useCallback(async () => {
		controller.current?.abort();
		const current = new AbortController();
		controller.current = current;
		setState((prev) =>
			prev.status === "ready" ? { ...prev, refreshing: true } : prev,
		);
		try {
			const data = await fetcher(current.signal);
			if (current.signal.aborted) return;
			setState({ status: "ready", data, refreshing: false, error: null });
		} catch (error) {
			if (current.signal.aborted) return;
			if (error instanceof DashboardApiError && error.status === 401) {
				onExpiredRef.current();
				return;
			}
			const err = error instanceof Error ? error : new Error(String(error));
			setState((prev) =>
				prev.status === "ready" &&
				!(error instanceof DashboardApiError && error.status === 404)
					? { ...prev, refreshing: false, error: err }
					: { status: "error", error: err },
			);
		}
	}, [fetcher]);

	useEffect(() => {
		void load();
		return () => controller.current?.abort();
	}, [load]);

	const replace = useCallback((data: T) => {
		controller.current?.abort();
		setState({ status: "ready", data, refreshing: false, error: null });
	}, []);

	return { state, reload: load, replace };
}
