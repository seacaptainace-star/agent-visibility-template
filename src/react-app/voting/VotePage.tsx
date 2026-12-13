import { useCallback, useEffect, useState } from "react";
import { Link, navigate, pollPath } from "../router";
import { type Campaign, fetchSample } from "./api";
import { readCampaignBranding } from "./metadata";
import VotingBoard from "./VotingBoard";

export interface VotePageProps {
	/** The campaign from the URL, or null when the URL's id isn't valid. */
	campaignId: number | null;
	invite?: string | null;
	sample?: boolean;
}

function pageTitle(campaign: Campaign): string {
	const client = readCampaignBranding(campaign.metadata).client;
	return `${campaign.name}${client ? ` · ${client}` : ""} · Live poll`;
}

/**
 * The dedicated poll page. Only live public polls show a share control.
 */
export default function VotePage({ campaignId, invite, sample = false }: VotePageProps) {
	const [campaign, setCampaign] = useState<Campaign | null>(null);
	const [sampleError, setSampleError] = useState(false);
	const [shareStatus, setShareStatus] = useState("");
	const shareable = campaign?.status === "live" && campaign.participation === "public" && !invite;

	useEffect(() => {
		if (!sample) return;
		const controller = new AbortController();
		void fetchSample(controller.signal)
			.then((demo) => { if (!controller.signal.aborted) navigate(pollPath(demo.id), { replace: true }); })
			.catch(() => { if (!controller.signal.aborted) setSampleError(true); });
		return () => controller.abort();
	}, [sample]);

	useEffect(() => {
		document.title = campaign
			? pageTitle(campaign)
			: sample ? "Sample poll · Civic Field" : campaignId === null
				? "Poll not found · Live poll"
				: "Live poll";
	}, [campaign, campaignId, sample]);

	const handleCampaign = useCallback((next: Campaign | null) => {
		setCampaign(next);
	}, []);

	return (
		<div className="vb-page">
			<nav className="vb-nav" aria-label="Poll">
				<Link href="/">← Civic Field</Link>
				<div className="vb-nav-actions">
					{shareable && <button type="button" className="vb-share" onClick={async () => {
						try {
							await navigator.clipboard.writeText(`${window.location.origin}${pollPath(campaign.id)}`);
							setShareStatus("Link copied");
						} catch {
							setShareStatus("Copy the address to share");
						}
					}}>Share poll</button>}
					{shareable && <span role="status">{shareStatus}</span>}
				</div>
			</nav>
			<main>
				<h1 className="vb-sr-only">
					{campaign ? `Poll: ${campaign.name}` : "Campaign poll"}
				</h1>
				{sample ? (
					<section className="vb" role={sampleError ? "alert" : "status"}>
						<h2 className="vb-title">{sampleError ? "The sample poll is unavailable" : "Opening the sample poll…"}</h2>
						{sampleError && <Link href="/">Return to Civic Field</Link>}
					</section>
				) : campaignId === null ? (
					<section className="vb vb-error" role="alert">
						<h2 className="vb-title">That isn't a campaign id</h2>
						<p className="vb-tagline">
							Poll links look like <code>{pollPath(1)}</code>.
						</p>
					</section>
				) : (
					<VotingBoard
						campaignId={campaignId}
						invite={invite}
						onCampaignChange={handleCampaign}
					/>
				)}
			</main>
		</div>
	);
}
