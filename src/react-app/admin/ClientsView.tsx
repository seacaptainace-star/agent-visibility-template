import { type FormEvent, useCallback, useState } from "react";
import { formatInt } from "../dashboard/charts";
import { ErrorBlock, PageSkeleton, useLoad } from "../dashboard/common";
import { Link, adminPaths, navigate } from "../router";
import {
	type MemberAccess,
	createClient,
	fetchClients,
	invitePerson,
} from "./api";
import { ACCESS_HELP, ACCESS_LABELS, NoticeLine, formatDate, useAction } from "./ui";

export default function ClientsView({ onExpired }: { onExpired: () => void }) {
	const fetcher = useCallback((signal: AbortSignal) => fetchClients(signal), []);
	const { state, reload } = useLoad(fetcher, onExpired);
	const [onboarding, setOnboarding] = useState(false);

	if (state.status === "loading") return <PageSkeleton />;
	if (state.status === "error") {
		return (
			<ErrorBlock title="Clients couldn't load" onRetry={reload}>
				{state.error.message}
			</ErrorBlock>
		);
	}
	const { clients, unassignedCampaigns } = state.data;

	return (
		<div>
			<header className="db-head">
				<div>
					<p className="db-kicker">Admin portal</p>
					<h1 className="db-title">Clients</h1>
					<p className="db-sub">
						Each client's people see only that client's campaigns.
					</p>
				</div>
				{!onboarding && (
					<button type="button" className="db-button" onClick={() => setOnboarding(true)}>
						Onboard a client
					</button>
				)}
			</header>

			{onboarding && (
				<OnboardClient onExpired={onExpired} onCancel={() => setOnboarding(false)} />
			)}

			{unassignedCampaigns > 0 && (
				<p className="ad-callout">
					{formatInt(unassignedCampaigns)}{" "}
					{unassignedCampaigns === 1 ? "campaign isn't" : "campaigns aren't"} linked to a
					client yet, so only admins can see{" "}
					{unassignedCampaigns === 1 ? "it" : "them"}.{" "}
					<Link href={adminPaths.campaigns()}>Assign in Campaigns</Link>.
				</p>
			)}

			{clients.length === 0 ? (
				<section className="db-empty">
					<h2>No clients yet</h2>
					<p>Onboard your first client to start building campaigns for them.</p>
				</section>
			) : (
				<div className="db-table-wrap">
					<table className="ad-table">
						<thead>
							<tr>
								<th scope="col">Client</th>
								<th scope="col" className="db-num">Live / campaigns</th>
								<th scope="col" className="db-num">People</th>
								<th scope="col" className="db-num">Votes</th>
								<th scope="col">Onboarded</th>
							</tr>
						</thead>
						<tbody>
							{clients.map((client) => (
								<tr key={client.id}>
									<th scope="row">
										<Link href={adminPaths.client(client.id)} className="ad-row-link">
											{client.name}
										</Link>
										{client.contactEmail && (
											<span className="ad-row-sub">{client.contactEmail}</span>
										)}
									</th>
									<td className="db-num">
										{formatInt(client.liveCampaigns)} / {formatInt(client.campaigns)}
									</td>
									<td className="db-num">{formatInt(client.members)}</td>
									<td className="db-num">{formatInt(client.totalVotes)}</td>
									<td>{formatDate(client.createdAt)}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
}

/**
 * Creates the client and, optionally, invites its first contact with access
 * to it, then opens the client's page.
 */
function OnboardClient({ onExpired, onCancel }: { onExpired: () => void; onCancel: () => void }) {
	const [name, setName] = useState("");
	const [contactEmail, setContactEmail] = useState("");
	const [notes, setNotes] = useState("");
	const [invite, setInvite] = useState(true);
	const [access, setAccess] = useState<MemberAccess>("manager");
	const { busy, notice, setNotice, run } = useAction(onExpired);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const email = contactEmail.trim();
		const created = await run("create", () =>
			createClient({ name: name.trim(), contactEmail: email || undefined, notes }),
		);
		if (!created) return;
		if (invite && email) {
			const invited = await run("invite", () =>
				invitePerson({ email, clientId: created.client.id, access }),
			);
			if (!invited) {
				// The client exists; say why the invite didn't go out, then move on.
				setNotice((current) => current && {
					tone: "error",
					text: `${created.client.name} was created, but the invite failed: ${current.text} You can invite them from the client's page.`,
				});
				window.setTimeout(() => navigate(adminPaths.client(created.client.id)), 2500);
				return;
			}
		}
		navigate(adminPaths.client(created.client.id));
	}

	return (
		<section className="ad-panel ad-onboard" aria-labelledby="ad-onboard-title">
			<h2 id="ad-onboard-title" className="ad-panel-title">
				Onboard a client
			</h2>
			<form className="ad-form" onSubmit={submit}>
				<div className="ad-grid">
					<label className="db-field">
						<span>Client name</span>
						<input
							required
							maxLength={200}
							value={name}
							onChange={(event) => setName(event.target.value)}
							placeholder="Example: Alder Creek Water District"
						/>
					</label>
					<label className="db-field">
						<span>
							Main contact email <span className="ad-optional">optional</span>
						</span>
						<input
							type="email"
							value={contactEmail}
							onChange={(event) => setContactEmail(event.target.value)}
							placeholder="organizer@client.example"
						/>
					</label>
				</div>
				<label className="db-field">
					<span>
						Notes <span className="ad-optional">optional, admins only</span>
					</span>
					<textarea
						rows={3}
						maxLength={4000}
						value={notes}
						onChange={(event) => setNotes(event.target.value)}
						placeholder="Contract, billing contact, poll cadence…"
					/>
				</label>
				{contactEmail.trim() && (
					<fieldset className="ad-fieldset">
						<legend className="db-sr-only">Invite the contact</legend>
						<label className="ad-check">
							<input
								type="checkbox"
								checked={invite}
								onChange={(event) => setInvite(event.target.checked)}
							/>
							<span>Invite {contactEmail.trim()} to the dashboard</span>
						</label>
						{invite && (
							<div className="ad-radios" role="radiogroup" aria-label="Their access">
								{(["viewer", "analyst", "manager"] as const).map((level) => (
									<label key={level} className="ad-radio">
										<input
											type="radio"
											name="onboard-access"
											checked={access === level}
											onChange={() => setAccess(level)}
										/>
										<span>
											<strong>{ACCESS_LABELS[level]}</strong>
											<span className="ad-row-sub">{ACCESS_HELP[level]}</span>
										</span>
									</label>
								))}
							</div>
						)}
					</fieldset>
				)}
				<div className="ad-form-actions">
					<button type="submit" className="db-button" disabled={busy !== null}>
						{busy === "create"
							? "Creating…"
							: busy === "invite"
								? "Sending invite…"
								: invite && contactEmail.trim()
									? "Create client and send invite"
									: "Create client"}
					</button>
					<button type="button" className="db-ghost" onClick={onCancel} disabled={busy !== null}>
						Cancel
					</button>
				</div>
				<NoticeLine notice={notice} />
			</form>
		</section>
	);
}
