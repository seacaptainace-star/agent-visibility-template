// The admin portal at /dashboard/admin: onboard clients, manage who can see
// what, and create and configure polling campaigns. The API scopes campaign
// managers to their own clients and reserves account administration for admins.
import type { ReactNode } from "react";
import { type AdminPage, Link, adminPaths } from "../router";
import { ErrorBlock } from "../dashboard/common";
import CampaignEditor from "./CampaignEditor";
import CampaignsView from "./CampaignsView";
import ClientDetailView from "./ClientDetailView";
import ClientsView from "./ClientsView";
import NewCampaignView from "./NewCampaignView";
import PeopleView from "./PeopleView";
import "./admin.css";

export interface AdminPortalProps {
	page: AdminPage;
	onExpired: () => void;
	isAdmin: boolean;
}

type Tab = "clients" | "campaigns" | "people";

function tabOf(page: AdminPage): Tab | null {
	switch (page.view) {
		case "clients":
		case "client":
			return "clients";
		case "campaigns":
		case "campaign":
		case "new-campaign":
			return "campaigns";
		case "people":
			return "people";
		default:
			return null;
	}
}

const TABS: { tab: Tab; label: string; href: string }[] = [
	{ tab: "clients", label: "Clients", href: adminPaths.clients() },
	{ tab: "campaigns", label: "Campaigns", href: adminPaths.campaigns() },
	{ tab: "people", label: "People & access", href: adminPaths.people() },
];

export default function AdminPortal({ page, onExpired, isAdmin }: AdminPortalProps) {
	const active = tabOf(page);
	if (!isAdmin && active !== "campaigns") {
		return (
			<ErrorBlock title="Platform administration requires administrator access">
				<Link href={adminPaths.campaigns()}>Go to campaign management</Link>.
			</ErrorBlock>
		);
	}
	let body: ReactNode;
	switch (page.view) {
		case "clients":
			body = <ClientsView onExpired={onExpired} />;
			break;
		case "client":
			body = <ClientDetailView key={page.clientId} clientId={page.clientId} onExpired={onExpired} />;
			break;
		case "campaigns":
			body = <CampaignsView onExpired={onExpired} isAdmin={isAdmin} />;
			break;
		case "new-campaign":
			body = <NewCampaignView initialClientId={page.clientId} onExpired={onExpired} isAdmin={isAdmin} />;
			break;
		case "campaign":
			body = <CampaignEditor key={page.campaignId} campaignId={page.campaignId} onExpired={onExpired} isAdmin={isAdmin} />;
			break;
		case "people":
			body = <PeopleView onExpired={onExpired} />;
			break;
		default:
			body = (
				<ErrorBlock title="There's no admin page here">
					<Link href={adminPaths.clients()}>Go to clients</Link>.
				</ErrorBlock>
			);
	}

	return (
		<div className="ad-portal">
			<nav className="ad-tabs" aria-label="Campaign workspace">
				{!isAdmin && <Link className="ad-tab" href="/dashboard">Results</Link>}
				{TABS.filter(({ tab }) => isAdmin || tab === "campaigns").map(({ tab, label, href }) => (
					<Link
						key={tab}
						href={href}
						className={`ad-tab${active === tab ? " is-active" : ""}`}
						aria-current={active === tab ? "page" : undefined}
					>
						{label}
					</Link>
				))}
			</nav>
			{body}
		</div>
	);
}
