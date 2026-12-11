import { useCallback, useEffect, useRef, useState } from "react";
import { Link, pollPath } from "../router";
import type { Campaign } from "./api";
import { readCampaignBranding } from "./metadata";
import VotingBoard from "./VotingBoard";

export interface VotePageProps {
	/** The campaign from the URL, or null when the URL's id isn't valid. */
	campaignId: number | null;
}

type ShareState =
	| { status: "idle" }
	| { status: "copied" }
	| { status: "manual"; url: string };

function pageTitle(campaign: Campaign): string {
	const client = readCampaignBranding(campaign.metadata).client;
	return `${campaign.name}${client ? ` · ${client}` : ""} · Live poll`;
}

/**
 * The dedicated poll page, served at /vote/<campaignId>. Its URL is the link
 * to share: opening it goes straight to that campaign's live poll.
 */
export default function VotePage({ campaignId }: VotePageProps) {
	const [campaign, setCampaign] = useState<Campaign | null>(null);
	const [share, setShare] = useState<ShareState>({ status: "idle" });
	const resetTimer = useRef<number | undefined>(undefined);

	useEffect(() => {
		document.title = campaign
			? pageTitle(campaign)
			: campaignId === null
				? "Poll not found · Live poll"
				: "Live poll";
	}, [campaign, campaignId]);

	useEffect(() => () => window.clearTimeout(resetTimer.current), []);

	const handleCampaign = useCallback((next: Campaign | null) => {
		setCampaign(next);
	}, []);

	async function sharePoll() {
		if (!campaign) return;
		const url = new URL(pollPath(campaign.id), window.location.origin).href;
		window.clearTimeout(resetTimer.current);
		if (typeof navigator.share === "function") {
			try {
				await navigator.share({ title: pageTitle(campaign), url });
				return;
			} catch (error) {
				// The visitor closed the share sheet: nothing else to do.
				if (error instanceof DOMException && error.name === "AbortError") {
					return;
				}
			}
		}
		try {
			await navigator.clipboard.writeText(url);
			setShare({ status: "copied" });
			resetTimer.current = window.setTimeout(
				() => setShare({ status: "idle" }),
				2500,
			);
		} catch {
			// No clipboard access (e.g. an insecure context): show the link so it
			// can be copied by hand.
			setShare({ status: "manual", url });
		}
	}

	return (
		<div className="vb-page">
			<nav className="vb-nav" aria-label="Poll">
				<Link href="/">← Agent Visibility</Link>
				<div className="vb-nav-actions">
					<span>Live poll</span>
					{campaign && (
						<button type="button" className="vb-share" onClick={sharePoll}>
							{share.status === "copied" ? "Link copied" : "Share poll"}
						</button>
					)}
				</div>
			</nav>
			{share.status === "manual" && (
				<p className="vb-share-manual">
					<label>
						Copy this link to share the poll:{" "}
						<input
							readOnly
							value={share.url}
							onFocus={(event) => event.currentTarget.select()}
							autoFocus
						/>
					</label>
				</p>
			)}
			<span className="vb-sr-only" role="status">
				{share.status === "copied" ? "Poll link copied to the clipboard." : ""}
			</span>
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
