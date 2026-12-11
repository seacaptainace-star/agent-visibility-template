import VotingBoard from "./VotingBoard";

/** The campaign seeded by the demo migration, shown at /vote. */
export const DEFAULT_CAMPAIGN_ID = 1;

/**
 * Reads the campaign from `/vote/<id>` (or `/vote?campaignId=<id>`), falling
 * back to the demo campaign. Returns null for an id that isn't a positive
 * integer.
 */
function campaignIdFromLocation(location: Location): number | null {
	const fromPath = location.pathname.match(/^\/vote\/([^/]+)\/?$/)?.[1];
	const raw =
		fromPath ?? new URLSearchParams(location.search).get("campaignId");
	if (raw === null || raw === undefined || raw === "") return DEFAULT_CAMPAIGN_ID;
	const id = Number(raw);
	return Number.isSafeInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}

export default function VotePage() {
	const campaignId = campaignIdFromLocation(window.location);

	return (
		<div className="vb-page">
			<nav className="vb-nav">
				<a href="/">← Agent Visibility</a>
				<span>Live poll</span>
			</nav>
			<main>
				<h1 className="vb-sr-only">Campaign vote</h1>
				{campaignId === null ? (
					<section className="vb vb-error" role="alert">
						<h2 className="vb-title">That isn't a campaign id</h2>
						<p className="vb-tagline">
							Campaign links look like <code>/vote/1</code>.
						</p>
					</section>
				) : (
					<VotingBoard campaignId={campaignId} />
				)}
			</main>
		</div>
	);
}
