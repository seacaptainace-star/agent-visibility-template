import {
	type CSSProperties,
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	type Campaign,
	type Poll,
	type VotePayload,
	VotesApiError,
	castVote,
	fetchPoll,
} from "./api";
import { readCampaignBranding, readOptionDetails } from "./metadata";
import { useVoterId } from "./useVoterId";
import "./voting.css";

export interface VotingBoardProps {
	/** The campaign to show and vote in. */
	campaignId: number;
	/**
	 * The id to vote as. Pass it when the host app knows who the user is;
	 * otherwise an anonymous id remembered in this browser is used.
	 */
	userId?: string;
	invite?: string | null;
	/**
	 * How often the options and the voter's own votes (e.g. cast in another
	 * tab) are refreshed while the tab is visible.
	 */
	pollIntervalMs?: number;
	/**
	 * Called with the campaign once it has loaded (and again if its name or
	 * branding changes), or with null while it is loading or can't be shown.
	 */
	onCampaignChange?: (campaign: Campaign | null) => void;
}

type Feedback = { tone: "success" | "info" | "error"; text: string };

/** Hides a branding image that fails to load instead of showing a broken icon. */
function hideBrokenImage(event: { currentTarget: HTMLImageElement }) {
	event.currentTarget.hidden = true;
}

/** Marks an option as voted locally without waiting for a refetch. */
function applyVote(
	current: Poll | null,
	campaignId: number,
	optionId: number,
): Poll | null {
	if (!current || current.campaign.id !== campaignId) return current;
	if (current.votedOptionIds.includes(optionId)) return current;
	return {
		...current,
		votedOptionIds: [...current.votedOptionIds, optionId],
	};
}

/**
 * The public voting board: a campaign's options and a vote button. It never
 * shows counts, percentages or a leader (the public API doesn't return them),
 * so votes already cast can't sway the ones still to come. Results live on
 * the client dashboard at /dashboard, behind a login.
 */
export default function VotingBoard({
	campaignId,
	userId: explicitUserId,
	invite,
	pollIntervalMs = 30_000,
	onCampaignChange,
}: VotingBoardProps) {
	const userId = useVoterId(campaignId, explicitUserId);
	const [poll, setPoll] = useState<Poll | null>(null);
	const [loadError, setLoadError] = useState<Error | null>(null);
	const [selectedId, setSelectedId] = useState<number | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [feedback, setFeedback] = useState<Feedback | null>(null);
	const [justVotedId, setJustVotedId] = useState<number | null>(null);

	// Every fetch gets a sequence number; only the latest one may update state,
	// so a slow poll can never overwrite newer data (for example a fresh vote).
	const requestSeq = useRef(0);
	const inFlight = useRef<AbortController | null>(null);
	// Guards against double submits before React re-renders the disabled button.
	const submittingRef = useRef(false);

	const discardPendingFetches = useCallback(() => {
		requestSeq.current += 1;
		inFlight.current?.abort();
		inFlight.current = null;
	}, []);

	const refresh = useCallback(async () => {
		discardPendingFetches();
		const seq = requestSeq.current;
		const controller = new AbortController();
		inFlight.current = controller;
		try {
			const next = await fetchPoll(campaignId, userId, controller.signal, invite);
			if (seq !== requestSeq.current) return;
			setPoll(next);
			setLoadError(null);
		} catch (error) {
			if (controller.signal.aborted || seq !== requestSeq.current) return;
			if (error instanceof VotesApiError && error.status === 404) {
				setPoll(null);
			}
			setLoadError(
				error instanceof Error ? error : new Error("Could not load the poll."),
			);
		}
	}, [campaignId, userId, invite, discardPendingFetches]);

	useEffect(() => {
		setPoll(null);
		setLoadError(null);
		setSelectedId(null);
		setFeedback(null);
		setJustVotedId(null);
		void refresh();

		const poll = () => {
			if (document.visibilityState === "visible" && !submittingRef.current) {
				void refresh();
			}
		};
		const timer = window.setInterval(poll, Math.max(pollIntervalMs, 1000));
		document.addEventListener("visibilitychange", poll);
		return () => {
			window.clearInterval(timer);
			document.removeEventListener("visibilitychange", poll);
			discardPendingFetches();
		};
	}, [refresh, pollIntervalMs, discardPendingFetches]);

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!poll || poll.preview || poll.inviteUsed || poll.campaign.status !== "live" || selectedId === null || submittingRef.current) return;

		const optionId = selectedId;
		const title =
			poll.options.find((option) => option.id === optionId)?.title ??
			"that option";
		// (userId, optionId) is the votes table's primary key: one vote per
		// user per option. Don't send a pair that is already stored.
		if (poll.votedOptionIds.includes(optionId)) {
			setSelectedId(null);
			setFeedback({ tone: "info", text: `You already voted for “${title}”.` });
			return;
		}

		const payload: VotePayload = { campaignId, userId, optionId };
		submittingRef.current = true;
		setSubmitting(true);
		setFeedback(null);
		try {
			await castVote(payload, invite);
			discardPendingFetches();
			setPoll((current) => {
				const next = applyVote(current, campaignId, optionId);
				return next && invite ? { ...next, inviteUsed: true } : next;
			});
			setSelectedId(null);
			setJustVotedId(optionId);
			setFeedback({ tone: "success", text: `Vote recorded for “${title}”.` });
		} catch (error) {
			if (error instanceof VotesApiError && error.code === "invite_used") {
				setSelectedId(null);
				setFeedback({ tone: "info", text: error.message });
			} else if (error instanceof VotesApiError && error.code === "already_voted") {
				// The database already holds this (userId, optionId) pair, e.g.
				// from another tab. It was counted once; mark it as voted.
				discardPendingFetches();
				setPoll((current) => applyVote(current, campaignId, optionId));
				setSelectedId(null);
				setFeedback({
					tone: "info",
					text: `You had already voted for “${title}”. It is counted once.`,
				});
			} else if (error instanceof VotesApiError && error.code === "campaign_closed") {
				setSelectedId(null);
				setFeedback({ tone: "info", text: "Voting in this poll has closed." });
			} else if (error instanceof VotesApiError && error.status === 404) {
				setSelectedId(null);
				setFeedback({
					tone: "error",
					text: error.message,
				});
			} else {
				setFeedback({
					tone: "error",
					text:
						error instanceof Error
							? `Your vote wasn't saved: ${error.message}`
							: "Your vote wasn't saved. Please try again.",
				});
			}
		} finally {
			submittingRef.current = false;
			setSubmitting(false);
			void refresh();
		}
	}

	const current = poll?.campaign.id === campaignId ? poll : null;

	// Report the campaign to the host page, but only when it actually changes:
	// polls return a fresh object every few seconds.
	const onCampaignChangeRef = useRef(onCampaignChange);
	onCampaignChangeRef.current = onCampaignChange;
	const shownCampaign = current?.campaign ?? null;
	const campaignKey = shownCampaign ? JSON.stringify(shownCampaign) : "";
	useEffect(() => {
		onCampaignChangeRef.current?.(shownCampaign);
	}, [campaignKey]);

	if (!current) {
		if (!loadError) return <BoardSkeleton />;
		return (
			<BoardError
				campaignId={campaignId}
				error={loadError}
				onRetry={() => {
					setLoadError(null);
					void refresh();
				}}
			/>
		);
	}

	const { campaign, options } = current;
	const voted = new Set(current.votedOptionIds);
	// Gray-label branding. Everything is applied as CSS custom properties on
	// this section only, so one campaign's branding never leaks into another
	// board on the same page.
	const brand = readCampaignBranding(campaign.metadata);
	const style: Record<string, string> = {};
	if (brand.accentColor) style["--vb-accent"] = brand.accentColor;
	if (brand.fontFamily) {
		style["--vb-display"] = `${brand.fontFamily}, Georgia, serif`;
	}
	// Draft polls are only shown to admins as a preview; closed polls stay
	// readable. Neither accepts votes.
	const jurisdiction = typeof campaign.metadata.jurisdiction === "string" ? campaign.metadata.jurisdiction : "";
	const open = campaign.status === "live" && !current.preview && !current.inviteUsed;
	const selected = open
		? (options.find((option) => option.id === selectedId) ?? null)
		: null;
	const allVoted = options.length > 0 && options.every((o) => voted.has(o.id));
	const headingId = `vb-title-${campaign.id}`;

	return (
		<section
			className="vb"
			style={style as CSSProperties}
			aria-labelledby={headingId}
		>
			<header className="vb-head">
				<div className="vb-heading">
					{brand.logoUrl && (
						<img
							className="vb-logo"
							src={brand.logoUrl}
							alt={brand.client ? `${brand.client} logo` : ""}
							referrerPolicy="no-referrer"
							onError={hideBrokenImage}
						/>
					)}
					{brand.client && <p className="vb-client">{brand.client}</p>}
					{jurisdiction && <p className="vb-jurisdiction">{jurisdiction}</p>}
					<h2 className="vb-title" id={headingId}>
						{campaign.name}
					</h2>
					{brand.tagline && <p className="vb-tagline">{brand.tagline}</p>}
				</div>
			</header>

			{current.preview && (
				<p className="vb-banner vb-banner-draft" role="status">
					Manager preview. This view doesn’t accept responses.
				</p>
			)}
			{current.inviteUsed && <p className="vb-banner" role="status">A response has been recorded for this invitation.</p>}
			{campaign.participation === "invite" && open && <p className="vb-banner">This invitation accepts one response. Please don’t forward the link.</p>}
			{campaign.status === "closed" && (
				<p className="vb-banner vb-banner-closed" role="status">
					Voting in this poll has closed. Thank you to everyone who took part.
				</p>
			)}

			{loadError && (
				<p className="vb-banner" role="status">
					Couldn't refresh the poll: {loadError.message} Retrying
					automatically.
				</p>
			)}

			{options.length === 0 ? (
				<div className="vb-empty">
					<p className="vb-empty-title">No options yet</p>
					<p>Options added to this campaign in the admin portal appear here.</p>
				</div>
			) : (
				<form className="vb-form" onSubmit={handleSubmit}>
					<fieldset className="vb-fieldset" disabled={submitting || !open}>
						<legend className="vb-sr-only">Choose an option to vote for</legend>
						<ol className="vb-options">
							{options.map((option, index) => {
								const isVoted = voted.has(option.id);
								const isSelected = option.id === selectedId;
								const info = readOptionDetails(option.metadata);
								const itemStyle: Record<string, string | number> = {
									"--vb-i": index,
								};
								if (info.color) itemStyle["--vb-option"] = info.color;
								const classes = [
									"vb-option",
									isVoted && "is-voted",
									isSelected && "is-selected",
									justVotedId === option.id && "is-fresh",
								]
									.filter(Boolean)
									.join(" ");
								return (
									<li
										key={option.id}
										className="vb-item"
										style={itemStyle as CSSProperties}
									>
										<label className={classes}>
											<input
												className="vb-radio"
												type="radio"
												name={`campaign-${campaign.id}`}
												value={option.id}
												checked={isSelected}
												disabled={isVoted}
												onChange={() => {
													setSelectedId(option.id);
													setFeedback(null);
												}}
											/>
											<span className="vb-mark" aria-hidden="true">
												{isVoted ? (
													<svg viewBox="0 0 16 16" width="14" height="14">
														<path
															d="M3 8.5l3.2 3L13 4.5"
															fill="none"
															stroke="currentColor"
															strokeWidth="2"
															strokeLinecap="round"
															strokeLinejoin="round"
														/>
													</svg>
												) : (
													String(index + 1).padStart(2, "0")
												)}
											</span>
											<span className="vb-body">
												{info.imageUrl && (
													<img
														className="vb-avatar"
														src={info.imageUrl}
														alt={info.imageAlt ?? ""}
														loading="lazy"
														referrerPolicy="no-referrer"
														onError={hideBrokenImage}
													/>
												)}
												<span className="vb-text">
													<span className="vb-option-title">
														{info.color && (
															<span className="vb-swatch" aria-hidden="true" />
														)}
														{option.title}
													</span>
													{info.description && (
														<span className="vb-desc">{info.description}</span>
													)}
													{info.candidate.length > 0 && (
														<span className="vb-params">
															{info.candidate.map((param) => (
																<span className="vb-param" key={param.key}>
																	<span className="vb-param-label">
																		{param.label}
																	</span>{" "}
																	<span className="vb-param-value">
																		{param.value}
																	</span>
																</span>
															))}
														</span>
													)}
													{info.policyTags.length > 0 && (
														<span className="vb-policy">
															<span className="vb-sr-only">Tags: </span>
															{info.policyTags.map((tag) => (
																<span className="vb-policy-tag" key={tag}>
																	{tag}
																</span>
															))}
														</span>
													)}
													{isVoted && (
														<span className="vb-tags">
															<span className="vb-tag vb-tag-voted">Your vote</span>
														</span>
													)}
												</span>
											</span>
										</label>
									</li>
								);
							})}
						</ol>
					</fieldset>

					<div className="vb-actions">
						<button
							type="submit"
							className="vb-submit"
							disabled={selected === null || submitting}
						>
							{!open
								? current.inviteUsed
									? "Response recorded"
									: campaign.status === "closed"
									? "Voting has closed"
									: "Preview only"
								: submitting
								? "Submitting…"
								: selected
									? `Vote for “${selected.title}”`
									: allVoted
										? "You've voted for every option"
										: "Pick an option to vote"}
						</button>
						<p
							className={`vb-feedback${feedback ? ` is-${feedback.tone}` : ""}`}
							role={feedback?.tone === "error" ? "alert" : "status"}
						>
							{feedback?.text}
						</p>
					</div>
				</form>
			)}

			<footer className="vb-foot">
				<p className="vb-method">
					Results are shared only with authorized workspace users. {campaign.participation === "invite" ? "Each invitation accepts one response." : "The poll records one response per option from this browser."}
					{brand.disclosure && <> {brand.disclosure}</>}
				</p>
				{campaign.participation === "public" && !current.preview && <span>Browser ID <code>{userId.slice(0, 8)}</code></span>}
			</footer>
		</section>
	);
}

function BoardSkeleton() {
	return (
		<section className="vb vb-skeleton" aria-busy="true" aria-label="Loading poll">
			<header className="vb-head">
				<div className="vb-heading">
					<span className="vb-shimmer" style={{ width: "9rem", height: "0.8rem" }} />
					<span className="vb-shimmer" style={{ width: "80%", height: "2.4rem" }} />
					<span className="vb-shimmer" style={{ width: "60%", height: "1rem" }} />
				</div>
			</header>
			<ol className="vb-options">
				{[0, 1, 2, 3].map((i) => (
					<li key={i} className="vb-item">
						<span className="vb-shimmer vb-shimmer-row" />
					</li>
				))}
			</ol>
		</section>
	);
}

function BoardError({
	campaignId,
	error,
	onRetry,
}: {
	campaignId: number;
	error: Error;
	onRetry: () => void;
}) {
	const notFound =
		error instanceof VotesApiError && error.code === "campaign_not_found";
	const unavailable =
		error instanceof VotesApiError && error.code === "api_unavailable";
	return (
		<section className="vb vb-error" role="alert">
			<p className="vb-client">Campaign {campaignId}</p>
			<h2 className="vb-title">
				{notFound ? "This poll isn't available" : "The poll couldn't load"}
			</h2>
			<p className="vb-tagline">
				{notFound
					? "Check that you opened the complete link from the organizer. The poll may not be open yet, or your invitation may have been revoked."
					: unavailable
						? "The voting API runs as a Netlify Function. Open this page on a Netlify deploy or under netlify dev."
						: error.message}
			</p>
			{!notFound && (
				<button type="button" className="vb-submit" onClick={onRetry}>
					Try again
				</button>
			)}
		</section>
	);
}
