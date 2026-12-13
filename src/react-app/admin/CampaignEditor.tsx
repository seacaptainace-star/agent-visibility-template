import { type CSSProperties, type FormEvent, useCallback, useEffect, useState } from "react";
import type { CampaignStatus } from "../dashboard/api";
import { formatInt } from "../dashboard/charts";
import { ErrorBlock, PageSkeleton, StatusBadge, useLoad } from "../dashboard/common";
import { Link, adminPaths, dashboardPath, navigate, pollPath } from "../router";
import { readCampaignBranding, safeColor, safeImageUrl } from "../voting/metadata";
import {
	type AdminOption,
	type CampaignConfig,
	addOption,
	generatePollInvites,
	revokePollInvites,
	deleteCampaign,
	deleteOption,
	duplicateCampaign,
	fetchCampaignConfig,
	reorderOptions,
	resetVotes,
	updateCampaign,
	updateOption,
} from "./api";
import {
	type CampaignForm,
	EMPTY_OPTION_FORM,
	type OptionForm,
	applyCampaignForm,
	applyOptionForm,
	campaignForm,
	optionForm,
} from "./metadata";
import { ColorField } from "./NewCampaignView";
import { NoticeLine, Section, useAction } from "./ui";

type Props = { campaignId: number; onExpired: () => void; isAdmin: boolean };

/** The campaign accent as a CSS variable for the previews in this page. */
function accentStyle(accent: string | null): CSSProperties {
	return { "--ad-accent": accent ?? "#246355" } as CSSProperties;
}

export default function CampaignEditor({ campaignId, onExpired, isAdmin }: Props) {
	const fetcher = useCallback((signal: AbortSignal) => fetchCampaignConfig(campaignId, signal), [campaignId]);
	const { state, reload, replace } = useLoad(fetcher, onExpired);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="This campaign couldn't load" onRetry={reload}>
				{state.error.message} <Link href={adminPaths.campaigns()}>Back to campaigns</Link>.
			</ErrorBlock>
		);
	}
	const data = state.data;
	const { campaign } = data;
	const brand = readCampaignBranding(campaign.metadata);
	const shared = { data, replace, onExpired };

	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<p className="db-crumb">
				{campaign.client && isAdmin ? (
					<Link href={adminPaths.client(campaign.client.id)}>← {campaign.client.name}</Link>
				) : (
					<Link href={adminPaths.campaigns()}>← Campaigns</Link>
				)}
			</p>
			<header className="db-head">
				<div>
					<p className="db-kicker db-card-kicker">
						<span>Campaign #{campaign.id}</span>
						<StatusBadge status={campaign.status} />
					</p>
					<h1 className="db-title">{campaign.name}</h1>
					<p className="db-sub">
						<Link href={pollPath(campaign.id)}>
							{campaign.status === "draft" || campaign.participation === "invite" ? "Preview the poll" : "Open the public poll"}
						</Link>
						{" · "}
						<Link href={dashboardPath(campaign.id)}>Results</Link>
						{" · "}
						{formatInt(data.totalVotes)} {data.totalVotes === 1 ? "vote" : "votes"}
					</p>
				</div>
				<DuplicateButton {...shared} />
			</header>

			<Publishing {...shared} />
			<Distribution {...shared} />
			<Basics {...shared} />
			<Branding {...shared} accent={brand.accentColor} />
			<Options {...shared} accent={brand.accentColor} />
			<DangerZone {...shared} isAdmin={isAdmin} />
		</div>
	);
}

type SectionProps = {
	data: CampaignConfig;
	replace: (data: CampaignConfig) => void;
	onExpired: () => void;
};

function DuplicateButton({ data, onExpired }: SectionProps) {
	const { busy, notice, run } = useAction(onExpired);
	return (
		<div className="ad-head-actions">
			<button
				type="button"
				className="db-ghost"
				disabled={busy !== null}
				onClick={async () => {
					const copy = await run("duplicate", () => duplicateCampaign(data.campaign.id));
					if (copy) navigate(adminPaths.campaign(copy.campaign.id));
				}}
				title="Copy the question, branding and options into a new draft, without votes"
			>
				{busy ? "Duplicating…" : "Duplicate as draft"}
			</button>
			{notice && <NoticeLine notice={notice} />}
		</div>
	);
}

const STATUS_CHOICES: { value: CampaignStatus; label: string; help: string }[] = [
	{ value: "draft", label: "Draft", help: "Only workspace managers and administrators can see it." },
	{ value: "live", label: "Live", help: "Accept responses using the participation setting below." },
	{ value: "closed", label: "Closed", help: "No new responses are accepted." },
];

function Publishing({ data, replace, onExpired }: SectionProps) {
	const { campaign } = data;
	const { busy, notice, run } = useAction(onExpired);

	async function choose(status: CampaignStatus) {
		if (status === campaign.status) return;
		if (status === "live" && data.options.length < 2) {
			if (!window.confirm("This poll has fewer than two options. Make it live anyway?")) return;
		}
		if (status === "closed" && !window.confirm("Close the poll? Voters will no longer be able to vote.")) return;
		const next = await run(
			"status",
			() => updateCampaign(campaign.id, { status }),
			status === "live" ? "The poll is live." : status === "closed" ? "The poll is closed." : "The poll is a draft again.",
		);
		if (next) replace(next);
	}

	return (
		<Section id="ad-publishing" title="Publishing">
			<div className="ad-status-choices" role="radiogroup" aria-label="Campaign status">
				{STATUS_CHOICES.map((choice) => (
					<label key={choice.value} className={`ad-status-choice${campaign.status === choice.value ? " is-on" : ""}`}>
						<input
							type="radio"
							name="campaign-status"
							checked={campaign.status === choice.value}
							disabled={busy !== null}
							onChange={() => void choose(choice.value)}
						/>
						<span className="ad-status-name">
							<StatusBadge status={choice.value} />
						</span>
						<span className="ad-row-sub">{choice.help}</span>
					</label>
				))}
			</div>
			<NoticeLine notice={notice} />
		</Section>
	);
}

function Distribution({ data, replace, onExpired }: SectionProps) {
	const { campaign, invites } = data;
	const { busy, notice, run } = useAction(onExpired);
	const [mode, setMode] = useState(campaign.participation);
	const [count, setCount] = useState(1);
	const [links, setLinks] = useState<string[]>([]);
	const [copyMessage, setCopyMessage] = useState("");
	const link = `${window.location.origin}${pollPath(campaign.id)}`;
	const linkList = links.join("\n");
	const inviteOnly = campaign.participation === "invite";

	useEffect(() => {
		setMode(campaign.participation);
		setLinks([]);
		setCopyMessage("");
	}, [campaign.participation]);

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next = await run("mode", () => updateCampaign(campaign.id, { participation: mode }), "Participation setting saved.");
		if (next) replace(next);
	}

	async function generate(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next = await run("generate", () => generatePollInvites(campaign.id, count));
		if (!next) return;
		setCopyMessage("");
		setLinks(next.codes.map((code) => `${link}#poll-invite=${code}`));
		const config = await run("refresh", () => fetchCampaignConfig(campaign.id));
		if (config) replace(config);
	}

	async function revoke() {
		if (!window.confirm("Revoke every unused invitation for this poll? Recorded responses are kept.")) return;
		const next = await run("revoke", () => revokePollInvites(campaign.id));
		if (!next) return;
		setLinks([]);
		setCopyMessage("");
		const config = await run("refresh", () => fetchCampaignConfig(campaign.id));
		if (config) replace(config);
	}

	async function copy(value: string) {
		try {
			await navigator.clipboard.writeText(value);
			setCopyMessage("Copied to clipboard.");
		} catch {
			setCopyMessage("Clipboard unavailable. Select and copy the links manually.");
		}
	}

	return (
		<Section id="ad-distribution" title="Participation and sharing">
			<p className="db-muted">Choose who can respond. Results and exports stay in the client workspace in either mode.</p>
			<form className="ad-form" onSubmit={save}>
				<label className="db-field">
					<span>Participation</span>
					<select className="ad-select" value={mode} onChange={(event) => setMode(event.target.value === "public" ? "public" : "invite")}>
						<option value="invite">Invitation only</option>
						<option value="public">Public · participants can share</option>
					</select>
					<span className="ad-hint">{mode === "public" ? "Anyone with the public link can open the poll once it is live. Switching to public revokes unused invitations." : "The plain poll link stops working for participants. Send a different one-time link to each intended respondent."}</span>
				</label>
				<div className="ad-form-actions">
					<button className="db-button" disabled={busy !== null || mode === campaign.participation}>Save participation</button>
				</div>
			</form>
			{inviteOnly ? (
				<div className="ad-stack">
					<p className="db-muted">{invites.unused} unused · {invites.used} used. Send one link per person through your own channel. A link accepts the first response submitted; it does not verify identity or address.{campaign.status !== "live" && " Links accept responses when the poll is live."}</p>
					<form className="ad-toolbar" onSubmit={generate}>
						<label className="db-field">
							<span>Number of invitations</span>
							<input type="number" min={1} max={100} required value={count || ""} onChange={(event) => setCount(Number(event.target.value))} />
						</label>
						<button className="db-button" disabled={busy !== null}>Generate one-time links</button>
						<button type="button" className="db-ghost" disabled={busy !== null || invites.unused === 0} onClick={() => void revoke()}>Revoke unused links</button>
					</form>
					{links.length > 0 && <label className="db-field">
						<span>New invitation links</span>
						<textarea readOnly rows={Math.min(links.length + 1, 8)} value={linkList} onFocus={(event) => event.target.select()} />
						<span className="ad-hint">Copy these now. They won’t be shown again after you leave this page or generate a new batch.</span>
					</label>}
					{links.length > 0 && <div><button type="button" className="db-ghost" onClick={() => void copy(linkList)}>Copy invitation links</button></div>}
				</div>
			) : campaign.status !== "draft" && (
				<div className="ad-link-row">
					<span className="db-muted">Public participant link</span>
					<code>{link}</code>
					<button type="button" className="db-ghost" onClick={() => void copy(link)}>Copy public link</button>
				</div>
			)}
			{copyMessage && <p role="status" className="db-muted">{copyMessage}</p>}
			<NoticeLine notice={notice} />
		</Section>
	);
}

function Basics({ data, replace, onExpired }: SectionProps) {
	const { campaign } = data;
	const [name, setName] = useState(campaign.name);
	const savedJurisdiction = typeof campaign.metadata.jurisdiction === "string" ? campaign.metadata.jurisdiction : "";
	const [jurisdiction, setJurisdiction] = useState(savedJurisdiction);
	const { busy, notice, run } = useAction(onExpired);
	const dirty = name !== campaign.name || jurisdiction !== savedJurisdiction;
	// Show what the server stored after a save (or a change made elsewhere).
	useEffect(() => {
		setName(campaign.name);
		setJurisdiction(savedJurisdiction);
	}, [campaign.name, savedJurisdiction]);

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next = await run(
			"save",
			() =>
				updateCampaign(campaign.id, {
					name: name.trim(),
					...(jurisdiction !== savedJurisdiction ? { metadata: { ...campaign.metadata, jurisdiction: jurisdiction.trim() } } : {}),
				}),
			"Saved.",
		);
		if (next) replace(next);
	}

	return (
		<Section id="ad-basics" title="Question and client">
			<form className="ad-form" onSubmit={save}>
				<label className="db-field">
					<span>Poll question</span>
					<input required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
				</label>
				<label className="db-field">
					<span>District or community <span className="ad-optional">optional</span></span>
					<input maxLength={120} value={jurisdiction} onChange={(event) => setJurisdiction(event.target.value)} />
				</label>
				<p className="db-muted">Results belong to {campaign.client?.name ?? "the platform administrators"}. A poll can’t be transferred between client workspaces.</p>
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null || !dirty}>
						{busy ? "Saving…" : "Save"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</Section>
	);
}

function Branding({ data, replace, onExpired, accent }: SectionProps & { accent: string | null }) {
	const { campaign } = data;
	const initial = campaignForm(campaign.metadata);
	const [form, setForm] = useState<CampaignForm>(initial);
	const [raw, setRaw] = useState(() => JSON.stringify(campaign.metadata, null, 2));
	// Show what the server stored after a save, in both the form and the JSON.
	const savedJson = JSON.stringify(campaign.metadata);
	useEffect(() => {
		const saved = JSON.parse(savedJson) as Record<string, unknown>;
		setForm(campaignForm(saved));
		setRaw(JSON.stringify(saved, null, 2));
	}, [savedJson]);
	const { busy, notice, setNotice, run } = useAction(onExpired);
	const dirty = JSON.stringify(form) !== JSON.stringify(initial);
	const set = (key: keyof CampaignForm) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
	const logoInvalid = form.logoUrl.trim() !== "" && !safeImageUrl(form.logoUrl);

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const next = await run(
			"save",
			() => updateCampaign(campaign.id, { metadata: applyCampaignForm(campaign.metadata, form) }),
			"Branding saved.",
		);
		if (next) replace(next);
	}

	async function saveRaw() {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			setNotice({ tone: "error", text: "That isn't valid JSON." });
			return;
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			setNotice({ tone: "error", text: "Metadata must be a JSON object, like {}." });
			return;
		}
		const next = await run(
			"raw",
			() => updateCampaign(campaign.id, { metadata: parsed as Record<string, unknown> }),
			"Metadata saved.",
		);
		if (next) replace(next);
	}

	return (
		<Section id="ad-branding" title="Branding">
			<form className="ad-form" onSubmit={save}>
				<div className="ad-brand-preview" style={accentStyle(form.accentColor && safeColor(form.accentColor) ? form.accentColor : accent)} aria-hidden="true">
					<span className="ad-brand-client">{form.client || "Client name"}</span>
					<span className="ad-brand-title" style={form.fontFamily ? { fontFamily: `${form.fontFamily}, Georgia, serif` } : undefined}>
						{campaign.name}
					</span>
					{form.tagline && <span className="ad-brand-tagline">{form.tagline}</span>}
					<span className="ad-brand-button">Vote</span>
				</div>
				<div className="ad-grid">
					<label className="db-field">
						<span>Name shown on the poll</span>
						<input maxLength={80} value={form.client} onChange={(event) => set("client")(event.target.value)} />
					</label>
					<ColorField label="Accent colour" value={form.accentColor} onChange={set("accentColor")} allowEmpty />
				</div>
				<label className="db-field">
					<span>Intro</span>
					<input maxLength={400} value={form.tagline} onChange={(event) => set("tagline")(event.target.value)} />
				</label>
				<div className="ad-grid">
					<label className="db-field">
						<span>
							Logo URL <span className="ad-optional">https:// or a path on this site</span>
						</span>
						<input value={form.logoUrl} onChange={(event) => set("logoUrl")(event.target.value)} placeholder="https://…/logo.svg" />
						{logoInvalid && <span className="ad-hint is-error">This URL would be ignored. Use https:// or a path starting with /.</span>}
					</label>
					<label className="db-field">
						<span>
							Heading font <span className="ad-optional">must already be installed or loaded</span>
						</span>
						<input maxLength={120} value={form.fontFamily} onChange={(event) => set("fontFamily")(event.target.value)} placeholder="Georgia" />
					</label>
				</div>
				<label className="db-field">
					<span>
						Disclosure <span className="ad-optional">added to the poll's footer note</span>
					</span>
					<input maxLength={400} value={form.disclosure} onChange={(event) => set("disclosure")(event.target.value)} placeholder="Commissioned by …" />
				</label>
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null || !dirty}>
						{busy === "save" ? "Saving…" : "Save branding"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
			<details className="ad-advanced">
				<summary>Advanced: edit the raw campaign metadata</summary>
				<p className="db-note">
					The poll page reads the keys above; other keys are stored and returned by the public API, so never put
					private data here.
				</p>
				<textarea
					className="ad-code"
					rows={10}
					spellCheck={false}
					value={raw}
					onChange={(event) => setRaw(event.target.value)}
					aria-label="Campaign metadata JSON"
				/>
				<div className="ad-form-actions">
					<button type="button" className="db-ghost" disabled={busy !== null} onClick={() => void saveRaw()}>
						{busy === "raw" ? "Saving…" : "Save JSON"}
					</button>
				</div>
			</details>
		</Section>
	);
}

function Options({ data, replace, onExpired, accent }: SectionProps & { accent: string | null }) {
	const { campaign, options } = data;
	const { busy, notice, run } = useAction(onExpired);
	const [editing, setEditing] = useState<number | "new" | null>(options.length === 0 ? "new" : null);

	async function move(index: number, delta: number) {
		const ids = options.map((option) => option.id);
		const target = index + delta;
		if (target < 0 || target >= ids.length) return;
		[ids[index], ids[target]] = [ids[target], ids[index]];
		const next = await run("order", () => reorderOptions(campaign.id, ids));
		if (next) replace(next);
	}

	async function remove(option: AdminOption) {
		const warning =
			option.votes > 0
				? `Delete “${option.title}” and its ${option.votes} ${option.votes === 1 ? "vote" : "votes"}? This can't be undone.`
				: `Delete “${option.title}”?`;
		if (!window.confirm(warning)) return;
		const next = await run(`delete-${option.id}`, () => deleteOption(campaign.id, option.id), "Option deleted.");
		if (next) replace(next);
	}

	return (
		<Section
			id="ad-options"
			title="Options"
			aside={<span className="db-muted">Shown to voters in this order, never by votes</span>}
		>
			{campaign.status !== "draft" && data.totalVotes > 0 && (
				<p className="ad-callout">
					This poll already has votes. Renaming an option keeps its votes under the new name, so prefer adding a
					new option over rewording one.
				</p>
			)}
			{options.length > 0 && (
				<ol className="ad-options" style={accentStyle(accent)}>
					{options.map((option, index) => (
						<li key={option.id} className={`ad-option${editing === option.id ? " is-editing" : ""}`}>
							{editing === option.id ? (
								<OptionEditor
									initial={optionForm(option.title, option.metadata)}
									busy={busy !== null}
									submitLabel="Save option"
									onCancel={() => setEditing(null)}
									onSubmit={async (form) => {
										const next = await run(
											`edit-${option.id}`,
											() =>
												updateOption(campaign.id, option.id, {
													title: form.title.trim(),
													metadata: applyOptionForm(option.metadata, form),
												}),
											"Option saved.",
										);
										if (next) {
											replace(next);
											setEditing(null);
										}
									}}
								/>
							) : (
								<OptionRow
									option={option}
									index={index}
									last={index === options.length - 1}
									busy={busy !== null}
									onMove={(delta) => void move(index, delta)}
									onEdit={() => setEditing(option.id)}
									onDelete={() => void remove(option)}
								/>
							)}
						</li>
					))}
				</ol>
			)}
			{editing === "new" ? (
				<div className="ad-option is-editing is-new">
					<OptionEditor
						initial={EMPTY_OPTION_FORM}
						busy={busy !== null}
						submitLabel="Add option"
						onCancel={options.length > 0 ? () => setEditing(null) : undefined}
						onSubmit={async (form) => {
							const next = await run(
								"add",
								() =>
									addOption(campaign.id, {
										title: form.title.trim(),
										metadata: applyOptionForm({}, form),
									}),
								"Option added.",
							);
							if (next) {
								replace(next);
								setEditing("new");
								return true;
							}
							return false;
						}}
					/>
				</div>
			) : (
				<button type="button" className="db-ghost ad-add" onClick={() => setEditing("new")} disabled={busy !== null}>
					+ Add an option
				</button>
			)}
			<NoticeLine notice={notice} />
		</Section>
	);
}

function OptionRow({
	option,
	index,
	last,
	busy,
	onMove,
	onEdit,
	onDelete,
}: {
	option: AdminOption;
	index: number;
	last: boolean;
	busy: boolean;
	onMove: (delta: number) => void;
	onEdit: () => void;
	onDelete: () => void;
}) {
	const form = optionForm(option.title, option.metadata);
	return (
		<div className="ad-option-row">
			<span className="ad-option-num" aria-hidden="true">
				{String(index + 1).padStart(2, "0")}
			</span>
			<div className="ad-option-body">
				<span className="ad-option-title">
					{form.color && <span className="db-swatch" style={{ background: form.color }} aria-hidden="true" />}
					{option.title}
				</span>
				{form.description && <span className="ad-row-sub">{form.description}</span>}
				{(form.tags || form.details) && (
					<span className="ad-option-meta">
						{form.tags
							.split(",")
							.map((tag) => tag.trim())
							.filter(Boolean)
							.map((tag) => (
								<span key={tag} className="ad-pill">
									{tag}
								</span>
							))}
						{form.details && (
							<span className="ad-row-sub">{form.details.split("\n").length} detail(s)</span>
						)}
					</span>
				)}
			</div>
			<span className="ad-option-votes">
				{formatInt(option.votes)} <span className="db-muted">{option.votes === 1 ? "vote" : "votes"}</span>
			</span>
			<span className="ad-option-actions">
				<button
					type="button"
					className="ad-icon"
					onClick={() => onMove(-1)}
					disabled={busy || index === 0}
					aria-label={`Move “${option.title}” up`}
				>
					↑
				</button>
				<button
					type="button"
					className="ad-icon"
					onClick={() => onMove(1)}
					disabled={busy || last}
					aria-label={`Move “${option.title}” down`}
				>
					↓
				</button>
				<button type="button" className="db-ghost" onClick={onEdit} disabled={busy}>
					Edit
				</button>
				<button type="button" className="db-ghost ad-ghost-danger" onClick={onDelete} disabled={busy}>
					Delete
				</button>
			</span>
		</div>
	);
}

function OptionEditor({
	initial,
	busy,
	submitLabel,
	onSubmit,
	onCancel,
}: {
	initial: OptionForm;
	busy: boolean;
	submitLabel: string;
	onSubmit: (form: OptionForm) => Promise<boolean | void>;
	onCancel?: () => void;
}) {
	const [form, setForm] = useState<OptionForm>(initial);
	const set = (key: keyof OptionForm) => (value: string) => setForm((current) => ({ ...current, [key]: value }));
	const imageInvalid = form.imageUrl.trim() !== "" && !safeImageUrl(form.imageUrl);

	return (
		<form
			className="ad-form ad-option-form"
			onSubmit={async (event) => {
				event.preventDefault();
				const result = await onSubmit(form);
				if (result === true) setForm(EMPTY_OPTION_FORM);
			}}
		>
			<label className="db-field">
				<span>Option</span>
				<input required maxLength={300} value={form.title} onChange={(event) => set("title")(event.target.value)} autoFocus />
			</label>
			<label className="db-field">
				<span>
					Description <span className="ad-optional">optional</span>
				</span>
				<input maxLength={400} value={form.description} onChange={(event) => set("description")(event.target.value)} />
			</label>
			<div className="ad-grid">
				<label className="db-field">
					<span>
						Tags <span className="ad-optional">comma-separated, up to 8 shown</span>
					</span>
					<input value={form.tags} onChange={(event) => set("tags")(event.target.value)} placeholder="housing, transit" />
				</label>
				<ColorField label="Swatch colour" value={form.color} onChange={set("color")} allowEmpty />
			</div>
			<label className="db-field">
				<span>
					Details <span className="ad-optional">one “Label: value” per line, up to 8 shown</span>
				</span>
				<textarea
					rows={3}
					value={form.details}
					onChange={(event) => set("details")(event.target.value)}
					placeholder={"Party: Independent\nDistrict: 4"}
				/>
			</label>
			<div className="ad-grid">
				<label className="db-field">
					<span>
						Image URL <span className="ad-optional">optional</span>
					</span>
					<input value={form.imageUrl} onChange={(event) => set("imageUrl")(event.target.value)} placeholder="https://…" />
					{imageInvalid && <span className="ad-hint is-error">This URL would be ignored. Use https:// or a path starting with /.</span>}
				</label>
				<label className="db-field">
					<span>
						Image description <span className="ad-optional">for screen readers</span>
					</span>
					<input maxLength={160} value={form.imageAlt} onChange={(event) => set("imageAlt")(event.target.value)} />
				</label>
			</div>
			<div className="ad-form-actions">
				<button type="submit" className="db-button" disabled={busy}>
					{busy ? "Saving…" : submitLabel}
				</button>
				{onCancel && (
					<button type="button" className="db-ghost" onClick={onCancel} disabled={busy}>
						Cancel
					</button>
				)}
			</div>
		</form>
	);
}

function DangerZone({ data, replace, onExpired, isAdmin }: SectionProps & { isAdmin: boolean }) {
	const { campaign, totalVotes } = data;
	const { busy, notice, run } = useAction(onExpired);

	return (
		<Section id="ad-danger" title="Danger zone" tone="danger">
			<div className="ad-danger-row">
				<div>
					<h3 className="ad-subtitle">Reset votes</h3>
					<p className="db-note">
						Deletes all {formatInt(totalVotes)} {totalVotes === 1 ? "vote" : "votes"}, for example after a test run.
						Options and settings stay.
					</p>
				</div>
				<button
					type="button"
					className="ad-danger"
					disabled={busy !== null || totalVotes === 0}
					onClick={async () => {
						if (!window.confirm(`Delete all ${totalVotes} votes in “${campaign.name}”? This can't be undone.`)) return;
						const result = await run("reset", () => resetVotes(campaign.id));
						if (result) {
							const next = await fetchCampaignConfig(campaign.id).catch(() => null);
							if (next) replace(next);
						}
					}}
				>
					{busy === "reset" ? "Resetting…" : "Reset votes"}
				</button>
			</div>
			<div className="ad-danger-row">
				<div>
					<h3 className="ad-subtitle">Delete campaign</h3>
					<p className="db-note">Deletes the campaign, its options and every vote. The poll link stops working.</p>
				</div>
				<button
					type="button"
					className="ad-danger"
					disabled={busy !== null}
					onClick={async () => {
						const typed = window.prompt(`Type DELETE to delete “${campaign.name}” and its ${totalVotes} votes.`);
						if (typed?.trim().toUpperCase() !== "DELETE") return;
						const ok = await run("delete", () => deleteCampaign(campaign.id));
						if (ok !== undefined) {
							navigate(campaign.client && isAdmin ? adminPaths.client(campaign.client.id) : adminPaths.campaigns(), {
								replace: true,
							});
						}
					}}
				>
					{busy === "delete" ? "Deleting…" : "Delete campaign"}
				</button>
			</div>
			<NoticeLine notice={notice} />
		</Section>
	);
}
