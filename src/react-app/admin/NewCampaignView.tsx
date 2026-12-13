import { type FormEvent, useCallback, useState } from "react";
import type { CampaignStatus } from "../dashboard/api";
import { ErrorBlock, PageSkeleton, useLoad } from "../dashboard/common";
import { Link, adminPaths, navigate } from "../router";
import { safeColor } from "../voting/metadata";
import { type Participation, createCampaign, fetchClients } from "./api";
import { NoticeLine, useAction } from "./ui";

const DEFAULT_ACCENT = "#246355";

export default function NewCampaignView({
	initialClientId,
	onExpired,
	isAdmin,
}: {
	initialClientId: number | null;
	onExpired: () => void;
	isAdmin: boolean;
}) {
	const fetcher = useCallback((signal: AbortSignal) => fetchClients(signal), []);
	const { state, reload } = useLoad(fetcher, onExpired);
	const [clientId, setClientId] = useState<string>(initialClientId ? String(initialClientId) : "");
	const [name, setName] = useState("");
	const [displayName, setDisplayName] = useState("");
	const [tagline, setTagline] = useState("");
	const [jurisdiction, setJurisdiction] = useState("");
	const [participation, setParticipation] = useState<Participation>("invite");
	const [accent, setAccent] = useState(DEFAULT_ACCENT);
	const [optionsText, setOptionsText] = useState("");
	const [status, setStatus] = useState<CampaignStatus>("draft");
	const { busy, notice, setNotice, run } = useAction(onExpired);

	const clients = state.status === "ready" ? state.data.clients : [];
	const selected = clients.find((client) => String(client.id) === clientId) ?? (clients.length === 1 ? clients[0] : null);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="Clients couldn't load" onRetry={reload}>
				{state.error.message}
			</ErrorBlock>
		);
	}
	if (clients.length === 0) {
		return (
			<ErrorBlock title="No client workspace available">
				{isAdmin ? <Link href={adminPaths.clients()}>Onboard a client first</Link> : "A platform administrator must grant you manager access to a client workspace."}
			</ErrorBlock>
		);
	}

	const options = optionsText
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!selected) return;
		if (status === "live" && options.length < 2) {
			setNotice({ tone: "error", text: "A live poll needs at least two options. Add them, or save it as a draft." });
			return;
		}
		const metadata: Record<string, unknown> = {};
		metadata.client = displayName.trim() || selected.name;
		if (tagline.trim()) metadata.tagline = tagline.trim();
		if (jurisdiction.trim()) metadata.jurisdiction = jurisdiction.trim();
		if (safeColor(accent)) metadata.accentColor = accent;
		const created = await run("create", () =>
			createCampaign({
				clientId: selected.id,
				name: name.trim(),
				status,
				participation,
				metadata,
				options: options.map((title) => ({ title })),
			}),
		);
		if (created) navigate(adminPaths.campaign(created.campaign.id), { replace: true });
	}

	return (
		<div>
			<p className="db-crumb">
				<Link href={selected && isAdmin ? adminPaths.client(selected.id) : adminPaths.campaigns()}>
					← {selected && isAdmin ? selected.name : "Campaigns"}
				</Link>
			</p>
			<header className="db-head">
				<div>
					<p className="db-kicker">New campaign</p>
					<h1 className="db-title">Build a poll</h1>
					<p className="db-sub">
						Start with the basics. Branding, option details and order can be refined after it's created.
					</p>
				</div>
			</header>

			<form className="ad-form ad-panel" onSubmit={submit}>
				<div className="ad-grid">
					<label className="db-field">
						<span>Client</span>
						<select
							className="ad-select"
							required
							value={selected?.id ?? ""}
							onChange={(event) => setClientId(event.target.value)}
						>
							<option value="">Choose a client…</option>
							{clients.map((client) => (
								<option key={client.id} value={client.id}>
									{client.name}
								</option>
							))}
						</select>
					</label>
					<label className="db-field">
						<span>Name shown on the poll</span>
						<input
							maxLength={80}
							value={displayName}
							onChange={(event) => setDisplayName(event.target.value)}
							placeholder={selected?.name ?? "Example: Alder Creek Water District"}
						/>
					</label>
				</div>
				<label className="db-field">
					<span>Poll question</span>
					<input
						required
						maxLength={200}
						value={name}
						onChange={(event) => setName(event.target.value)}
						placeholder="What should the water district prioritize next year?"
					/>
				</label>
				<label className="db-field">
					<span>District or community <span className="ad-optional">optional</span></span>
					<input maxLength={120} value={jurisdiction} onChange={(event) => setJurisdiction(event.target.value)} placeholder="Example: County District 4" />
					<span className="ad-hint">Shown on the poll as context; it does not verify residency.</span>
				</label>
				<label className="db-field">
					<span>
						Intro <span className="ad-optional">optional</span>
					</span>
					<input
						maxLength={400}
						value={tagline}
						onChange={(event) => setTagline(event.target.value)}
						placeholder="A sentence of context for voters"
					/>
				</label>
				<div className="ad-grid">
					<label className="db-field">
						<span>
							Options <span className="ad-optional">one per line</span>
						</span>
						<textarea
							rows={6}
							value={optionsText}
							onChange={(event) => setOptionsText(event.target.value)}
							placeholder={"Repair aging water mains\nExpand drought preparedness"}
						/>
						<span className="ad-hint">{options.length} {options.length === 1 ? "option" : "options"}</span>
					</label>
					<div className="ad-stack">
						<ColorField label="Accent colour" value={accent} onChange={setAccent} />
						<label className="db-field">
							<span>Participation</span>
							<select className="ad-select" value={participation} onChange={(event) => setParticipation(event.target.value === "public" ? "public" : "invite")}>
								<option value="invite">Invitation only</option>
								<option value="public">Public · participants can share</option>
							</select>
							<span className="ad-hint">Your results stay private in either mode.</span>
						</label>
						<fieldset className="ad-fieldset">
							<legend className="ad-legend">Start as</legend>
							<label className="ad-radio">
								<input type="radio" name="new-status" checked={status === "draft"} onChange={() => setStatus("draft")} />
								<span>
									<strong>Draft</strong>
									<span className="ad-row-sub">Hidden from participants; managers can preview it</span>
								</span>
							</label>
							<label className="ad-radio">
								<input type="radio" name="new-status" checked={status === "live"} onChange={() => setStatus("live")} />
								<span>
									<strong>Live</strong>
									<span className="ad-row-sub">{participation === "invite" ? "Voting opens for invited participants" : "Anyone with the public link can respond"}</span>
								</span>
							</label>
						</fieldset>
					</div>
				</div>
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null || !selected}>
						{busy ? "Creating…" : status === "live" ? "Create and go live" : "Create draft"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</div>
	);
}

/** A colour picker paired with a hex text field. */
export function ColorField({
	label,
	value,
	onChange,
	allowEmpty = false,
}: {
	label: string;
	value: string;
	onChange: (value: string) => void;
	allowEmpty?: boolean;
}) {
	const valid = safeColor(value);
	const expanded = valid && valid.length === 4 ? `#${[...valid.slice(1)].map((c) => c + c).join("")}` : valid;
	return (
		<div className="db-field">
			<span>{label}</span>
			<span className="ad-color">
				<input
					type="color"
					aria-label={`${label} picker`}
					value={expanded ?? "#888888"}
					onChange={(event) => onChange(event.target.value)}
				/>
				<input
					aria-label={`${label} hex value`}
					value={value}
					maxLength={7}
					placeholder={allowEmpty ? "none" : "#c2552d"}
					onChange={(event) => onChange(event.target.value.trim())}
				/>
				{allowEmpty && value && (
					<button type="button" className="db-ghost" onClick={() => onChange("")}>
						Clear
					</button>
				)}
			</span>
			{value && !valid && <span className="ad-hint is-error">Use a hex colour like #c2552d; this one would be ignored.</span>}
		</div>
	);
}
