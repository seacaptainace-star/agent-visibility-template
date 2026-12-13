import { type FormEvent, useCallback, useState } from "react";
import { formatInt } from "../dashboard/charts";
import {
	ErrorBlock,
	PageSkeleton,
	StatusBadge,
	formatRelative,
	useLoad,
} from "../dashboard/common";
import { Link, adminPaths, dashboardPath, navigate } from "../router";
import {
	type ClientDetail,
	type MemberAccess,
	deleteClient,
	fetchClient,
	invitePerson,
	removeMember,
	setMemberAccess,
	updateClient,
} from "./api";
import { ACCESS_HELP, ACCESS_LABELS, NoticeLine, Section, formatDate, useAction } from "./ui";

const STATUS_TEXT = {
	active: "Active",
	invited: "Invite sent",
	unconfirmed: "Not confirmed",
	missing: "Account deleted",
} as const;

export default function ClientDetailView({
	clientId,
	onExpired,
}: {
	clientId: number;
	onExpired: () => void;
}) {
	const fetcher = useCallback((signal: AbortSignal) => fetchClient(clientId, signal), [clientId]);
	const { state, reload } = useLoad(fetcher, onExpired);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="This client couldn't load" onRetry={reload}>
				{state.error.message} <Link href={adminPaths.clients()}>Back to clients</Link>.
			</ErrorBlock>
		);
	}
	const data = state.data;

	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<p className="db-crumb">
				<Link href={adminPaths.clients()}>← All clients</Link>
			</p>
			<header className="db-head">
				<div>
					<p className="db-kicker">Client · onboarded {formatDate(data.client.createdAt)}</p>
					<h1 className="db-title">{data.client.name}</h1>
					{data.client.contactEmail && (
						<p className="db-sub">
							Main contact <a href={`mailto:${data.client.contactEmail}`}>{data.client.contactEmail}</a>
						</p>
					)}
				</div>
				<Link href={adminPaths.newCampaign(clientId)} className="db-button ad-link-button">
					New campaign
				</Link>
			</header>

			<Section
				id="ad-client-campaigns"
				title="Campaigns"
				aside={<span className="db-muted">{formatInt(data.campaigns.length)} total</span>}
			>
				{data.campaigns.length === 0 ? (
					<p className="db-muted">
						No campaigns yet.{" "}
						<Link href={adminPaths.newCampaign(clientId)}>Create the first one</Link>.
					</p>
				) : (
					<div className="db-table-wrap">
						<table className="ad-table">
							<thead>
								<tr>
									<th scope="col">Campaign</th>
									<th scope="col">Status</th>
									<th scope="col" className="db-num">Options</th>
									<th scope="col" className="db-num">Votes</th>
									<th scope="col">Last vote</th>
									<th scope="col"><span className="db-sr-only">Results</span></th>
								</tr>
							</thead>
							<tbody>
								{data.campaigns.map((campaign) => (
									<tr key={campaign.id}>
										<th scope="row">
											<Link href={adminPaths.campaign(campaign.id)} className="ad-row-link">
												{campaign.name}
											</Link>
										</th>
										<td><StatusBadge status={campaign.status} /></td>
										<td className="db-num">{formatInt(campaign.options)}</td>
										<td className="db-num">{formatInt(campaign.totalVotes)}</td>
										<td>{formatRelative(campaign.lastVoteAt, "–")}</td>
										<td><Link href={dashboardPath(campaign.id)}>Results</Link></td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Section>

			<Members data={data} onChanged={reload} onExpired={onExpired} />
			<ClientDetails data={data} onChanged={reload} onExpired={onExpired} />
			<DeleteClient data={data} onExpired={onExpired} />
		</div>
	);
}

function Members({
	data,
	onChanged,
	onExpired,
}: {
	data: ClientDetail;
	onChanged: () => void;
	onExpired: () => void;
}) {
	const clientId = data.client.id;
	const { busy, notice, run } = useAction(onExpired);
	const [mode, setMode] = useState<"existing" | "invite">(data.people.length > 0 ? "existing" : "invite");
	const [personId, setPersonId] = useState("");
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [access, setAccess] = useState<MemberAccess>("viewer");

	async function add(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const done =
			mode === "existing"
				? await run("add", () => setMemberAccess(clientId, personId, access), "Access granted.")
				: await run(
						"add",
						() => invitePerson({ email: email.trim(), name: name.trim() || undefined, clientId, access }),
						`Invite sent to ${email.trim()}.`,
					);
		if (done) {
			setPersonId("");
			setEmail("");
			setName("");
			onChanged();
		}
	}

	return (
		<Section
			id="ad-client-members"
			title="People with access"
			aside={<span className="db-muted">Admins see every client without being listed</span>}
		>
			{data.members.length === 0 ? (
				<p className="db-muted">Nobody from this client can see its results yet.</p>
			) : (
				<div className="db-table-wrap">
					<table className="ad-table">
						<thead>
							<tr>
								<th scope="col">Person</th>
								<th scope="col">Account</th>
								<th scope="col">Access</th>
								<th scope="col"><span className="db-sr-only">Remove</span></th>
							</tr>
						</thead>
						<tbody>
							{data.members.map((member) => {
								const label = member.name || member.email || member.userId;
								return (
									<tr key={member.userId}>
										<th scope="row">
											{label}
											{member.name && member.email && (
												<span className="ad-row-sub">{member.email}</span>
											)}
											{member.isAdmin && <span className="ad-pill">Admin</span>}
										</th>
										<td>
											<span className={`ad-state is-${member.status}`}>{STATUS_TEXT[member.status]}</span>
										</td>
										<td>
											<select
												className="ad-select"
												aria-label={`Access for ${label}`}
												value={member.access}
												disabled={busy !== null}
												onChange={(event) => {
													const level = event.target.value as MemberAccess;
													void run(
														`access-${member.userId}`,
														() => setMemberAccess(clientId, member.userId, level),
														`${label} is now ${ACCESS_LABELS[level].toLowerCase()}.`,
													).then((ok) => ok !== undefined && onChanged());
												}}
											>
												<option value="viewer">{ACCESS_LABELS.viewer}</option>
												<option value="analyst">{ACCESS_LABELS.analyst}</option>
												<option value="manager">{ACCESS_LABELS.manager}</option>
											</select>
										</td>
										<td className="ad-cell-actions">
											<button
												type="button"
												className="db-ghost"
												disabled={busy !== null}
												onClick={() => {
													if (!window.confirm(`Remove ${label}'s access to ${data.client.name}?`)) return;
													void run(
														`remove-${member.userId}`,
														() => removeMember(clientId, member.userId),
														`${label} no longer has access.`,
													).then((ok) => ok !== undefined && onChanged());
												}}
											>
												Remove
											</button>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			<form className="ad-form ad-subform" onSubmit={add}>
				<h3 className="ad-subtitle">Give someone access</h3>
				<div className="ad-segmented" role="radiogroup" aria-label="Who to add">
					<label className={mode === "existing" ? "is-on" : undefined}>
						<input
							type="radio"
							name="member-mode"
							checked={mode === "existing"}
							disabled={data.people.length === 0}
							onChange={() => setMode("existing")}
						/>
						Existing account
					</label>
					<label className={mode === "invite" ? "is-on" : undefined}>
						<input type="radio" name="member-mode" checked={mode === "invite"} onChange={() => setMode("invite")} />
						Invite by email
					</label>
				</div>
				<div className="ad-grid">
					{mode === "existing" ? (
						<label className="db-field">
							<span>Account</span>
							<select
								className="ad-select"
								required
								value={personId}
								onChange={(event) => setPersonId(event.target.value)}
							>
								<option value="">Choose a person…</option>
								{data.people.map((person) => (
									<option key={person.id} value={person.id}>
										{person.name ? `${person.name} (${person.email ?? person.id})` : (person.email ?? person.id)}
									</option>
								))}
							</select>
						</label>
					) : (
						<>
							<label className="db-field">
								<span>Email</span>
								<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
							</label>
							<label className="db-field">
								<span>
									Name <span className="ad-optional">optional</span>
								</span>
								<input value={name} maxLength={200} onChange={(event) => setName(event.target.value)} />
							</label>
						</>
					)}
					<label className="db-field">
						<span>Access</span>
						<select className="ad-select" value={access} onChange={(event) => setAccess(event.target.value as MemberAccess)}>
							<option value="viewer">{ACCESS_LABELS.viewer}: {ACCESS_HELP.viewer.toLowerCase()}</option>
							<option value="analyst">{ACCESS_LABELS.analyst}: {ACCESS_HELP.analyst.toLowerCase()}</option>
							<option value="manager">{ACCESS_LABELS.manager}: {ACCESS_HELP.manager.toLowerCase()}</option>
						</select>
					</label>
				</div>
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null}>
						{busy === "add" ? "Saving…" : mode === "existing" ? "Grant access" : "Send invite"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</Section>
	);
}

function ClientDetails({
	data,
	onChanged,
	onExpired,
}: {
	data: ClientDetail;
	onChanged: () => void;
	onExpired: () => void;
}) {
	const [name, setName] = useState(data.client.name);
	const [contactEmail, setContactEmail] = useState(data.client.contactEmail ?? "");
	const [notes, setNotes] = useState(data.client.notes);
	const { busy, notice, run } = useAction(onExpired);
	const dirty =
		name !== data.client.name ||
		contactEmail !== (data.client.contactEmail ?? "") ||
		notes !== data.client.notes;

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const ok = await run(
			"save",
			() => updateClient(data.client.id, { name: name.trim(), contactEmail: contactEmail.trim() || null, notes }),
			"Client details saved.",
		);
		if (ok) onChanged();
	}

	return (
		<Section id="ad-client-details" title="Client details">
			<form className="ad-form" onSubmit={save}>
				<div className="ad-grid">
					<label className="db-field">
						<span>Client name</span>
						<input required maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
					</label>
					<label className="db-field">
						<span>Main contact email</span>
						<input type="email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} />
					</label>
				</div>
				<label className="db-field">
					<span>
						Notes <span className="ad-optional">admins only</span>
					</span>
					<textarea rows={4} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} />
				</label>
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null || !dirty}>
						{busy === "save" ? "Saving…" : "Save details"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</Section>
	);
}

function DeleteClient({ data, onExpired }: { data: ClientDetail; onExpired: () => void }) {
	const { busy, notice, run } = useAction(onExpired);
	const blocked = data.campaigns.length > 0;
	return (
		<Section id="ad-client-delete" title="Delete client" tone="danger">
			<p className="db-note">
				{blocked
					? "A client with campaigns can't be deleted. Move its campaigns to another client or delete them first."
					: "Deletes the client and removes everyone's access to it. Their accounts stay."}
			</p>
			<div className="ad-form-actions">
				<button
					type="button"
					className="ad-danger"
					disabled={blocked || busy !== null}
					onClick={async () => {
						if (!window.confirm(`Delete ${data.client.name}? This can't be undone.`)) return;
						const ok = await run("delete", () => deleteClient(data.client.id));
						if (ok !== undefined) navigate(adminPaths.clients(), { replace: true });
					}}
				>
					{busy === "delete" ? "Deleting…" : "Delete client"}
				</button>
			</div>
			<NoticeLine notice={notice} />
		</Section>
	);
}
