import { useCallback, useEffect, useState } from "react";
import { Link, pollPath } from "../router";
import type { Campaign } from "./api";
import { readCampaignBranding } from "./metadata";
import VotingBoard from "./VotingBoard";

export interface VotePageProps {
	/** The campaign from the URL, or null when the URL's id isn't valid. */
	campaignId: number | null;
}

function pageTitle(campaign: Campaign): string {
	const client = readCampaignBranding(campaign.metadata).client;
	return `${campaign.name}${client ? ` · ${client}` : ""} · Live poll`;
}

/**
 * The dedicated poll page, served at /vote/<campaignId>. Opening that URL goes
 * straight to the campaign's live poll. The page deliberately has no share
 * control: participants reach the ballot only through a direct link, and
 * handing those links out is left to the paying client or administrators.
 */
export default function VotePage({ campaignId }: VotePageProps) {
	const [campaign, setCampaign] = useState<Campaign | null>(null);

	useEffect(() => {
		document.title = campaign
			? pageTitle(campaign)
			: campaignId === null
				? "Poll not found · Live poll"
				: "Live poll";
	}, [campaign, campaignId]);

	const handleCampaign = useCallback((next: Campaign | null) => {
		setCampaign(next);
	}, []);

	return (
		<div className="vb-page">
			<nav className="vb-nav" aria-label="Poll">
				<Link href="/">← Agent Visibility</Link>
				<div className="vb-nav-actions">
					<span>Live poll</span>
				</div>
			</nav>
			<main>
				<h1 className="vb-sr-only">
					{campaign ? `Poll: ${campaign.name}` : "Campaign poll"}
				</h1>
				{campaignId === null ? (
					<section className="vb vb-error" role="alert">
						<h2 className="vb-title">That isn't a campaign id</h2>
						<p className="vb-tagline">
							Poll links look like <code>{pollPath(1)}</code>.
						</p>
					</section>
				) : (
					<VotingBoard
						campaignId={campaignId}
						onCampaignChange={handleCampaign}
					/>
				)}
			</main>
		</div>
	);
}
