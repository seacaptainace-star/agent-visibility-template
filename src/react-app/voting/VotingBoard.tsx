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
	type Tallies,
	type VotePayload,
	VotesApiError,
	castVote,
	fetchTallies,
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
	/** How often tallies are refreshed while the tab is visible. */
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

function formatShare(share: number): string {
	const pct = share * 100;
	return `${pct === 0 || pct === 100 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

function plural(count: number, word: string): string {
	return `${count.toLocaleString()} ${word}${count === 1 ? "" : "s"}`;
}

/** Applies a stored vote to the local tallies without waiting for a refetch. */
function applyVote(
	current: Tallies | null,
	campaignId: number,
	optionId: number,
	optionVotes?: number,
): Tallies | null {
	if (!current || current.campaign.id !== campaignId) return current;
	if (current.votedOptionIds.includes(optionId)) return current;
	let delta = 0;
	const options = current.options.map((option) => {
		if (option.id !== optionId || optionVotes === undefined) return option;
		const votes = Math.max(optionVotes, option.votes + 1);
		delta = votes - option.votes;
		return { ...option, votes };
	});
	return {
		...current,
		options,
		totalVotes: current.totalVotes + delta,
		votedOptionIds: [...current.votedOptionIds, optionId],
	};
}

export default function VotingBoard({
	campaignId,
	userId: explicitUserId,
	pollIntervalMs = 5000,
	onCampaignChange,
}: VotingBoardProps) {
	const userId = useVoterId(campaignId, explicitUserId);
	const [tallies, setTallies] = useState<Tallies | null>(null);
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
			const next = await fetchTallies(campaignId, userId, controller.signal);
			if (seq !== requestSeq.current) return;
			setTallies(next);
			setLoadError(null);
		} catch (error) {
			if (controller.signal.aborted || seq !== requestSeq.current) return;
			if (error instanceof VotesApiError && error.status === 404) {
				setTallies(null);
			}
			setLoadError(
				error instanceof Error ? error : new Error("Could not load the tallies."),
			);
		}
	}, [campaignId, userId, discardPendingFetches]);

	useEffect(() => {
		setTallies(null);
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
		if (!tallies || selectedId === null || submittingRef.current) return;

		const optionId = selectedId;
		const title =
			tallies.options.find((option) => option.id === optionId)?.title ??
			"that option";
		// (userId, optionId) is the votes table's primary key: one vote per
		// user per option. Don't send a pair that is already stored.
		if (tallies.votedOptionIds.includes(optionId)) {
			setSelectedId(null);
			setFeedback({ tone: "info", text: `You already voted for “${title}”.` });
			return;
		}

		const payload: VotePayload = { campaignId, userId, optionId };
		submittingRef.current = true;
		setSubmitting(true);
		setFeedback(null);
		try {
			const result = await castVote(payload);
			discardPendingFetches();
			setTallies((current) =>
				applyVote(current, campaignId, optionId, result.optionVotes),
			);
			setSelectedId(null);
			setJustVotedId(optionId);
			setFeedback({ tone: "success", text: `Vote recorded for “${title}”.` });
		} catch (error) {
			if (error instanceof VotesApiError && error.status === 409) {
				// The database already holds this (userId, optionId) pair, e.g.
				// from another tab. It was counted once; mark it as voted.
				discardPendingFetches();
				setTallies((current) => applyVote(current, campaignId, optionId));
				setSelectedId(null);
				setFeedback({
					tone: "info",
					text: `You had already voted for “${title}”. It is counted once.`,
				});
			} else if (error instanceof VotesApiError && error.status === 404) {
				setSelectedId(null);
				setFeedback({
					tone: "error",
					text: `“${title}” is no longer part of this campaign.`,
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

	const current = tallies?.campaign.id === campaignId ? tallies : null;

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

	const { campaign, options, totalVotes } = current;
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
	const leadingVotes = Math.max(0, ...options.map((option) => option.votes));
	const selected = options.find((option) => option.id === selectedId) ?? null;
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
					<h2 className="vb-title" id={headingId}>
						{campaign.name}
					</h2>
					{brand.tagline && <p className="vb-tagline">{brand.tagline}</p>}
				</div>
				<div className="vb-total">
					<span className="vb-total-num" key={totalVotes}>
						{totalVotes.toLocaleString()}
					</span>
					<span className="vb-total-label">
						{totalVotes === 1 ? "vote cast" : "votes cast"}
					</span>
				</div>
			</header>

			{loadError && (
				<p className="vb-banner" role="status">
					Live updates paused: {loadError.message} Retrying automatically.
				</p>
			)}

			{options.length === 0 ? (
				<div className="vb-empty">
					<p className="vb-empty-title">No options yet</p>
					<p>
						Add rows to the <code>options</code> table with{" "}
						<code>campaign_id = {campaign.id}</code> and they appear here.
					</p>
				</div>
			) : (
				<form className="vb-form" onSubmit={handleSubmit}>
					<fieldset className="vb-fieldset" disabled={submitting}>
						<legend className="vb-sr-only">Choose an option to vote for</legend>
						<ol className="vb-options">
							{options.map((option, index) => {
								const share = totalVotes > 0 ? option.votes / totalVotes : 0;
								const isVoted = voted.has(option.id);
								const isSelected = option.id === selectedId;
								const isLeading =
									leadingVotes > 0 && option.votes === leadingVotes;
								const info = readOptionDetails(option.metadata);
								const itemStyle: Record<string, string | number> = {
									"--vb-i": index,
								};
								if (info.color) itemStyle["--vb-option"] = info.color;
								const classes = [
									"vb-option",
									isVoted && "is-voted",
									isSelected && "is-selected",
									info.color && "has-color",
									isLeading && "is-leading",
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
											<span
												className="vb-bar"
												style={{ transform: `scaleX(${share})` }}
												aria-hidden="true"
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
													{(isVoted || isLeading) && (
														<span className="vb-tags">
															{isVoted && (
																<span className="vb-tag vb-tag-voted">Your vote</span>
															)}
															{isLeading && (
																<span className="vb-tag vb-tag-leading">Leading</span>
															)}
														</span>
													)}
												</span>
											</span>
											<span className="vb-count">
												<strong className="vb-pct" key={option.votes}>
													{formatShare(share)}
												</strong>
												<span className="vb-votes">
													{plural(option.votes, "vote")}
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
							{submitting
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
					Results are the raw, unweighted count of votes cast. Each voter can
					vote once per option.
					{brand.disclosure && <> {brand.disclosure}</>}
				</p>
				<span className={`vb-live${loadError ? " is-paused" : ""}`}>
					<span className="vb-dot" aria-hidden="true" />
					{loadError ? "Reconnecting" : "Live"} · updated{" "}
					{new Date(current.generatedAt).toLocaleTimeString()}
				</span>
				<span>
					Voting as <code title={userId}>{userId.slice(0, 8)}</code>
				</span>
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
				{notFound ? "This campaign doesn't exist" : "The poll couldn't load"}
			</h2>
			<p className="vb-tagline">
				{notFound
					? "Check the campaign id in the link. Campaigns are rows in the campaigns table."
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
