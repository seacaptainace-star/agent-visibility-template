// A small client-side router for the pages of the app. It covers what the
// app needs (path matching, canonical URLs, history navigation and links)
// without a routing dependency.
//
//   /                  Surface explorer (App). Unknown paths fall back here.
//   /vote/<id>         The poll for campaign <id>: the canonical, shareable URL.
//   /vote              Redirects (in the browser) to /vote/<DEFAULT_CAMPAIGN_ID>.
//   /vote?campaignId=<id>   Older link format, redirected to /vote/<id>.
//   /dashboard         Client dashboard: the signed-in client's campaigns.
//   /dashboard/<id>    Full results for campaign <id> (login required).
//   /dashboard/admin   Admin portal (admin role required), with sub-pages:
//     /dashboard/admin                     Clients
//     /dashboard/admin/clients/<id>        One client: details, people, campaigns
//     /dashboard/admin/campaigns           Every campaign
//     /dashboard/admin/campaigns/new       Create a campaign (?clientId=<id> preselects)
//     /dashboard/admin/campaigns/<id>      Configure a campaign and its options
//     /dashboard/admin/people              Identity users, invites and roles
//
// Deep links work on Netlify because `_redirects` serves index.html for every
// path that isn't a file, and the router picks the page from the URL.
import {
	type AnchorHTMLAttributes,
	type MouseEvent,
	useEffect,
	useMemo,
	useSyncExternalStore,
} from "react";

/** The campaign seeded by the demo migration, opened by a bare /vote. */
export const DEFAULT_CAMPAIGN_ID = 1;

const MAX_ID = 2_147_483_647; // Postgres INTEGER, the type of campaigns.id

export type Route =
	| { name: "home" }
	| { name: "poll"; campaignId: number }
	| { name: "poll-invalid"; raw: string }
	| { name: "dashboard" }
	| { name: "dashboard-campaign"; campaignId: number }
	| { name: "dashboard-invalid"; raw: string }
	| { name: "admin"; page: AdminPage };

/** A page of the admin portal. */
export type AdminPage =
	| { view: "clients" }
	| { view: "client"; clientId: number }
	| { view: "campaigns" }
	| { view: "new-campaign"; clientId: number | null }
	| { view: "campaign"; campaignId: number }
	| { view: "people" }
	| { view: "invalid" };

export const ADMIN_PATH = "/dashboard/admin";

export const adminPaths = {
	clients: () => ADMIN_PATH,
	client: (id: number) => `${ADMIN_PATH}/clients/${id}`,
	campaigns: () => `${ADMIN_PATH}/campaigns`,
	newCampaign: (clientId?: number) =>
		`${ADMIN_PATH}/campaigns/new${clientId ? `?clientId=${clientId}` : ""}`,
	campaign: (id: number) => `${ADMIN_PATH}/campaigns/${id}`,
	people: () => `${ADMIN_PATH}/people`,
};

export function pollPath(campaignId: number): string {
	return `/vote/${campaignId}`;
}

export const DASHBOARD_PATH = "/dashboard";

export function dashboardPath(campaignId?: number): string {
	return campaignId === undefined
		? DASHBOARD_PATH
		: `${DASHBOARD_PATH}/${campaignId}`;
}

function parseCampaignId(raw: string): number | null {
	if (!/^\d+$/.test(raw)) return null;
	const id = Number(raw);
	return Number.isSafeInteger(id) && id > 0 && id <= MAX_ID ? id : null;
}

function decode(segment: string): string {
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

function matchAdmin(path: string, search: string): AdminPage {
	const parts = path
		.slice(ADMIN_PATH.length)
		.split("/")
		.filter(Boolean)
		.map(decode);
	if (parts.length === 0) return { view: "clients" };
	const [section, raw, ...extra] = parts;
	if (extra.length > 0) return { view: "invalid" };
	if (section === "people" && raw === undefined) return { view: "people" };
	if (section === "clients") {
		if (raw === undefined) return { view: "clients" };
		const clientId = parseCampaignId(raw);
		return clientId === null ? { view: "invalid" } : { view: "client", clientId };
	}
	if (section === "campaigns") {
		if (raw === undefined) return { view: "campaigns" };
		if (raw === "new") {
			return {
				view: "new-campaign",
				clientId: parseCampaignId(new URLSearchParams(search).get("clientId") ?? ""),
			};
		}
		const campaignId = parseCampaignId(raw);
		return campaignId === null
			? { view: "invalid" }
			: { view: "campaign", campaignId };
	}
	return { view: "invalid" };
}

function matchDashboard(path: string, search: string): Route {
	if (path === ADMIN_PATH || path.startsWith(`${ADMIN_PATH}/`)) {
		return { name: "admin", page: matchAdmin(path, search) };
	}
	const rest = path.slice(DASHBOARD_PATH.length + 1);
	if (!rest) return { name: "dashboard" };
	const raw = decode(rest);
	const campaignId = parseCampaignId(raw);
	return campaignId === null
		? { name: "dashboard-invalid", raw }
		: { name: "dashboard-campaign", campaignId };
}

export function matchRoute(pathname: string, search: string): Route {
	const path = pathname.replace(/\/+$/, "") || "/";
	if (path === DASHBOARD_PATH || path.startsWith(`${DASHBOARD_PATH}/`)) {
		return matchDashboard(path, search);
	}
	if (path !== "/vote" && !path.startsWith("/vote/")) return { name: "home" };

	const rest = path.slice("/vote".length + 1);
	const raw = rest
		? decode(rest)
		: (new URLSearchParams(search).get("campaignId") ?? "");
	if (raw === "") return { name: "poll", campaignId: DEFAULT_CAMPAIGN_ID };
	const campaignId = parseCampaignId(raw);
	return campaignId === null
		? { name: "poll-invalid", raw }
		: { name: "poll", campaignId };
}

/** The URL a route should be shown and shared under, or null to leave it. */
function canonicalUrl(route: Route, location: Location): string | null {
	if (route.name === "dashboard" || route.name === "dashboard-campaign") {
		const path = dashboardPath(
			route.name === "dashboard" ? undefined : route.campaignId,
		);
		return `${path}${location.search}${location.hash}`;
	}
	if (route.name !== "poll") return null;
	const params = new URLSearchParams(location.search);
	params.delete("campaignId");
	const query = params.toString();
	return `${pollPath(route.campaignId)}${query ? `?${query}` : ""}${location.hash}`;
}

// History integration -----------------------------------------------------

const NAVIGATE_EVENT = "app:navigate";

function subscribe(onChange: () => void): () => void {
	window.addEventListener("popstate", onChange);
	window.addEventListener(NAVIGATE_EVENT, onChange);
	return () => {
		window.removeEventListener("popstate", onChange);
		window.removeEventListener(NAVIGATE_EVENT, onChange);
	};
}

function snapshot(): string {
	return `${window.location.pathname}${window.location.search}`;
}

export function navigate(to: string, { replace = false } = {}): void {
	const url = new URL(to, window.location.href);
	if (url.origin !== window.location.origin) {
		window.location.assign(url.href);
		return;
	}
	const next = `${url.pathname}${url.search}${url.hash}`;
	const current = `${snapshot()}${window.location.hash}`;
	if (next !== current) {
		window.history[replace ? "replaceState" : "pushState"](null, "", next);
	}
	window.dispatchEvent(new Event(NAVIGATE_EVENT));
	if (!replace && !url.hash) window.scrollTo(0, 0);
}

/** The route for the current URL; re-renders on navigation and back/forward. */
export function useRoute(): Route {
	const key = useSyncExternalStore(subscribe, snapshot);
	const route = useMemo(() => {
		const url = new URL(key, window.location.origin);
		return matchRoute(url.pathname, url.search);
	}, [key]);

	// Show the canonical URL in the address bar (e.g. /vote -> /vote/1), so
	// what the visitor copies or shares always names one specific campaign.
	useEffect(() => {
		const canonical = canonicalUrl(route, window.location);
		if (
			canonical &&
			canonical !== `${snapshot()}${window.location.hash}`
		) {
			navigate(canonical, { replace: true });
		}
	}, [route]);

	return route;
}

/**
 * An `<a>` that navigates in the browser for same-site links. Modified clicks
 * (new tab, download, …) and `target` links keep their normal behaviour.
 */
export function Link({
	href,
	onClick,
	...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
	function handleClick(event: MouseEvent<HTMLAnchorElement>) {
		onClick?.(event);
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			(props.target && props.target !== "_self") ||
			props.download !== undefined
		) {
			return;
		}
		const url = new URL(href, window.location.href);
		if (url.origin !== window.location.origin) return;
		event.preventDefault();
		navigate(url.href);
	}
	return <a href={href} onClick={handleClick} {...props} />;
}
