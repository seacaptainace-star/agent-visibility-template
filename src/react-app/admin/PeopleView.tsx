import { type FormEvent, useCallback, useMemo, useState } from "react";
import { useIdentityUser } from "../auth/session";
import { ErrorBlock, PageSkeleton, formatRelative, useLoad } from "../dashboard/common";
import { Link, adminPaths } from "../router";
import {
	type MemberAccess,
	type Person,
	deletePerson,
	fetchPeople,
	invitePerson,
	resendInvite,
	setAdmin,
} from "./api";
import { ACCESS_HELP, ACCESS_LABELS, NoticeLine, Section, useAction } from "./ui";

const STATUS_TEXT = {
	active: "Active",
	invited: "Invite sent",
	unconfirmed: "Not confirmed",
} as const;

export default function PeopleView({ onExpired }: { onExpired: () => void }) {
	const fetcher = useCallback((signal: AbortSignal) => fetchPeople(signal), []);
	const { state, reload } = useLoad(fetcher, onExpired);
	const auth = useIdentityUser();
	const selfId = auth.status === "ready" ? auth.user?.id.toLowerCase() : undefined;
	const [query, setQuery] = useState("");
	const { busy, notice, run } = useAction(onExpired);

	const users = state.status === "ready" ? state.data.users : [];
	const shown = useMemo(() => {
		const needle = query.trim().toLowerCase();
		if (!needle) return users;
		return users.filter(
			(user) =>
				(user.email ?? "").toLowerCase().includes(needle) ||
				(user.name ?? "").toLowerCase().includes(needle) ||
				user.memberships.some((m) => m.clientName.toLowerCase().includes(needle)),
		);
	}, [users, query]);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="People couldn't load" onRetry={reload}>
				{state.error.message}
			</ErrorBlock>
		);
	}

	const admins = users.filter((user) => user.isAdmin).length;

	async function toggleAdmin(person: Person) {
		const label = person.email ?? person.id;
		const makeAdmin = !person.isAdmin;
		if (
			makeAdmin &&
			!window.confirm(`Make ${label} an admin? Admins can see every client's results and change anything here.`)
		) {
			return;
		}
		const ok = await run(
			`admin-${person.id}`,
			() => setAdmin(person.id, makeAdmin),
			makeAdmin ? `${label} is now an admin.` : `${label} is no longer an admin.`,
		);
		if (ok) reload();
	}

	async function remove(person: Person) {
		const label = person.email ?? person.id;
		if (!window.confirm(`Delete ${label}'s account? They lose all access and would need a new invite.`)) return;
		const ok = await run(`delete-${person.id}`, () => deletePerson(person.id), `${label}'s account was deleted.`);
		if (ok !== undefined) reload();
	}

	async function resend(person: Person) {
		const ok = await run(`resend-${person.id}`, () => resendInvite(person.id), `Invite re-sent to ${person.email}.`);
		if (ok) reload();
	}

	return (
		<div className={state.refreshing ? "is-refreshing" : undefined}>
			<header className="db-head">
				<div>
					<p className="db-kicker">Admin portal</p>
					<h1 className="db-title">People &amp; access</h1>
					<p className="db-sub">
						{users.length} {users.length === 1 ? "account" : "accounts"} · {admins}{" "}
						{admins === 1 ? "admin" : "admins"}. Accounts are invite-only.
					</p>
				</div>
			</header>

			<InvitePerson clients={state.data.clients} onInvited={reload} onExpired={onExpired} />

			<Section
				id="ad-people"
				title="Accounts"
				aside={
					<label className="ad-search">
						<span className="db-sr-only">Search people</span>
						<input
							type="search"
							placeholder="Search by name, email or client"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
					</label>
				}
			>
				<dl className="ad-legend-list">
					<div>
						<dt>Admin</dt>
						<dd>Every client and campaign, and this portal</dd>
					</div>
					<div>
						<dt>{ACCESS_LABELS.analyst}</dt>
						<dd>{ACCESS_HELP.analyst} for the clients listed</dd>
						<dt>{ACCESS_LABELS.manager}</dt>
						<dd>{ACCESS_HELP.manager} for the clients listed</dd>
					</div>
					<div>
						<dt>{ACCESS_LABELS.viewer}</dt>
						<dd>{ACCESS_HELP.viewer} for the clients listed</dd>
					</div>
				</dl>
				<NoticeLine notice={notice} />
				{shown.length === 0 ? (
					<p className="db-muted">{users.length === 0 ? "No accounts yet." : "Nobody matches."}</p>
				) : (
					<div className="db-table-wrap">
						<table className="ad-table">
							<thead>
								<tr>
									<th scope="col">Person</th>
									<th scope="col">Account</th>
									<th scope="col">Client access</th>
									<th scope="col">Admin</th>
									<th scope="col"><span className="db-sr-only">Actions</span></th>
								</tr>
							</thead>
							<tbody>
								{shown.map((person) => {
									const isSelf = person.id.toLowerCase() === selfId;
									const label = person.name || person.email || person.id;
									return (
										<tr key={person.id}>
											<th scope="row">
												{label}
												{isSelf && <span className="ad-pill">You</span>}
												{person.name && person.email && <span className="ad-row-sub">{person.email}</span>}
											</th>
											<td>
												<span className={`ad-state is-${person.status}`}>{STATUS_TEXT[person.status]}</span>
												<span className="ad-row-sub">
													{person.status === "active"
														? `Last login ${formatRelative(person.lastSignInAt, "never")}`
														: person.invitedAt
															? `Invited ${formatRelative(person.invitedAt, "")}`
															: null}
												</span>
											</td>
											<td>
												{person.isAdmin ? (
													<span className="db-muted">All clients</span>
												) : person.memberships.length === 0 ? (
													<span className="ad-state is-missing">None yet</span>
												) : (
													<ul className="ad-access-list">
														{person.memberships.map((m) => (
															<li key={m.clientId}>
																<Link href={adminPaths.client(m.clientId)}>{m.clientName}</Link>{" "}
																<span className={`ad-pill is-${m.access}`}>{ACCESS_LABELS[m.access]}</span>
															</li>
														))}
													</ul>
												)}
											</td>
											<td>
												<label className="ad-switch">
													<input
														type="checkbox"
														role="switch"
														checked={person.isAdmin}
														disabled={busy !== null || (isSelf && person.isAdmin)}
														onChange={() => void toggleAdmin(person)}
														aria-label={`Admin role for ${label}`}
													/>
													<span aria-hidden="true" />
												</label>
											</td>
											<td className="ad-cell-actions">
												{person.status !== "active" && (
													<button
														type="button"
														className="db-ghost"
														disabled={busy !== null}
														onClick={() => void resend(person)}
													>
														{busy === `resend-${person.id}` ? "Sending…" : "Resend invite"}
													</button>
												)}
												{!isSelf && (
													<button
														type="button"
														className="db-ghost ad-ghost-danger"
														disabled={busy !== null}
														onClick={() => void remove(person)}
													>
														Delete
													</button>
												)}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
				<p className="db-note">
					Client access is granted per client on each client's page, or when inviting. Role changes take effect on
					the person's next request; you can't remove your own admin role or delete your own account.
				</p>
			</Section>
		</div>
	);
}

function InvitePerson({
	clients,
	onInvited,
	onExpired,
}: {
	clients: { id: number; name: string }[];
	onInvited: () => void;
	onExpired: () => void;
}) {
	const [email, setEmail] = useState("");
	const [name, setName] = useState("");
	const [role, setRole] = useState<"client" | "admin">("client");
	const [clientId, setClientId] = useState("");
	const [access, setAccess] = useState<MemberAccess>("viewer");
	const { busy, notice, run } = useAction(onExpired);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const address = email.trim();
		const ok = await run(
			"invite",
			() =>
				invitePerson({
					email: address,
					name: name.trim() || undefined,
					isAdmin: role === "admin",
					...(role === "client" && clientId ? { clientId: Number(clientId), access } : {}),
				}),
			`Invite sent to ${address}. They choose a password from the email.`,
		);
		if (ok) {
			setEmail("");
			setName("");
			onInvited();
		}
	}

	return (
		<Section id="ad-invite" title="Invite someone">
			<form className="ad-form" onSubmit={submit}>
				<div className="ad-grid">
					<label className="db-field">
						<span>Email</span>
						<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
					</label>
					<label className="db-field">
						<span>
							Name <span className="ad-optional">optional</span>
						</span>
						<input maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
					</label>
				</div>
				<div className="ad-segmented" role="radiogroup" aria-label="Kind of account">
					<label className={role === "client" ? "is-on" : undefined}>
						<input type="radio" name="invite-role" checked={role === "client"} onChange={() => setRole("client")} />
						Client user
					</label>
					<label className={role === "admin" ? "is-on" : undefined}>
						<input type="radio" name="invite-role" checked={role === "admin"} onChange={() => setRole("admin")} />
						Administrator
					</label>
				</div>
				{role === "client" ? (
					<div className="ad-grid">
						<label className="db-field">
							<span>Client</span>
							<select className="ad-select" value={clientId} onChange={(event) => setClientId(event.target.value)}>
								<option value="">No client yet (grant access later)</option>
								{clients.map((client) => (
									<option key={client.id} value={client.id}>
										{client.name}
									</option>
								))}
							</select>
						</label>
						<label className="db-field">
							<span>Access</span>
							<select
								className="ad-select"
								value={access}
								disabled={!clientId}
								onChange={(event) => setAccess(event.target.value as MemberAccess)}
							>
								<option value="viewer">{ACCESS_LABELS.viewer}: {ACCESS_HELP.viewer.toLowerCase()}</option>
								<option value="analyst">{ACCESS_LABELS.analyst}: {ACCESS_HELP.analyst.toLowerCase()}</option>
								<option value="manager">{ACCESS_LABELS.manager}: {ACCESS_HELP.manager.toLowerCase()}</option>
							</select>
						</label>
					</div>
				) : (
					<p className="ad-callout">Administrators see every client's results and can change anything in this portal.</p>
				)}
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null}>
						{busy ? "Sending…" : "Send invite"}
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</Section>
	);
}
