import {
	AuthError,
	MissingIdentityError,
	acceptInvite,
	login,
	requestPasswordRecovery,
	updateUser,
} from "@netlify/identity";
import { type FormEvent, type ReactNode, useState } from "react";

type Notice = { tone: "error" | "success" | "info"; text: string };

const MIN_PASSWORD_LENGTH = 8;

function describeError(error: unknown, context: "login" | "recovery" | "password"): string {
	if (error instanceof MissingIdentityError) {
		return "Login isn't available here. It runs on Netlify deploys of this site, not in local development.";
	}
	if (error instanceof AuthError) {
		if (context === "login" && (error.status === 401 || error.status === 400)) {
			// Never say which of the two was wrong.
			return "That email and password don't match an account.";
		}
		if (context === "recovery" && error.status === 429) {
			return "A reset email was sent recently. Check your inbox, or try again in a few minutes.";
		}
		if (context === "password" && error.status === 422) {
			return "Choose a longer or less common password.";
		}
		return error.message;
	}
	return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

function Panel({
	kicker,
	title,
	intro,
	children,
}: {
	kicker: string;
	title: string;
	intro?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="db-auth" aria-labelledby="db-auth-title">
			<p className="db-kicker">{kicker}</p>
			<h1 className="db-auth-title" id="db-auth-title">
				{title}
			</h1>
			{intro && <p className="db-auth-intro">{intro}</p>}
			{children}
		</section>
	);
}

function NoticeLine({ notice }: { notice: Notice | null }) {
	return (
		<p
			className={`db-notice${notice ? ` is-${notice.tone}` : ""}`}
			role={notice?.tone === "error" ? "alert" : "status"}
		>
			{notice?.text}
		</p>
	);
}

/** Email + password login, with a "forgot password" path. */
export function LoginPanel({ initialNotice }: { initialNotice?: Notice | null }) {
	const [mode, setMode] = useState<"login" | "forgot">("login");
	const [email, setEmail] = useState("");
	const [password, setPassword] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(initialNotice ?? null);

	async function handleLogin(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setNotice(null);
		try {
			// On success the auth listener swaps this panel for the dashboard.
			await login(email.trim(), password);
		} catch (error) {
			setNotice({ tone: "error", text: describeError(error, "login") });
			setBusy(false);
		}
	}

	async function handleForgot(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		setBusy(true);
		setNotice(null);
		try {
			await requestPasswordRecovery(email.trim());
			setNotice({
				tone: "success",
				text: "If that address has an account, a reset link is on its way. Open it on this device.",
			});
		} catch (error) {
			setNotice({ tone: "error", text: describeError(error, "recovery") });
		} finally {
			setBusy(false);
		}
	}

	if (mode === "forgot") {
		return (
			<Panel
				kicker="Client dashboard"
				title="Reset your password"
				intro="Enter the email address you were invited with. We'll send a link to choose a new password."
			>
				<form className="db-form" onSubmit={handleForgot}>
					<label className="db-field">
						<span>Email</span>
						<input
							type="email"
							autoComplete="email"
							required
							value={email}
							onChange={(event) => setEmail(event.target.value)}
						/>
					</label>
					<button type="submit" className="db-button" disabled={busy}>
						{busy ? "Sending…" : "Send reset link"}
					</button>
					<NoticeLine notice={notice} />
				</form>
				<button
					type="button"
					className="db-link-button"
					onClick={() => {
						setMode("login");
						setNotice(null);
					}}
				>
					← Back to log in
				</button>
			</Panel>
		);
	}

	return (
		<Panel
			kicker="Client dashboard"
			title="Log in to see your results"
			intro="Live results for your campaigns are private to your account. Accounts are by invitation from your account manager."
		>
			<form className="db-form" onSubmit={handleLogin}>
				<label className="db-field">
					<span>Email</span>
					<input
						type="email"
						autoComplete="username"
						required
						value={email}
						onChange={(event) => setEmail(event.target.value)}
					/>
				</label>
				<label className="db-field">
					<span>Password</span>
					<input
						type="password"
						autoComplete="current-password"
						required
						value={password}
						onChange={(event) => setPassword(event.target.value)}
					/>
				</label>
				<button type="submit" className="db-button" disabled={busy}>
					{busy ? "Logging in…" : "Log in"}
				</button>
				<NoticeLine notice={notice} />
			</form>
			<button
				type="button"
				className="db-link-button"
				onClick={() => {
					setMode("forgot");
					setNotice(null);
				}}
			>
				Forgot your password?
			</button>
		</Panel>
	);
}

function PasswordForm({
	submitLabel,
	busyLabel,
	onSubmit,
}: {
	submitLabel: string;
	busyLabel: string;
	onSubmit: (password: string) => Promise<void>;
}) {
	const [password, setPassword] = useState("");
	const [confirm, setConfirm] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(null);

	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (busy) return;
		if (password.length < MIN_PASSWORD_LENGTH) {
			setNotice({
				tone: "error",
				text: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
			});
			return;
		}
		if (password !== confirm) {
			setNotice({ tone: "error", text: "The two passwords don't match." });
			return;
		}
		setBusy(true);
		setNotice(null);
		try {
			await onSubmit(password);
		} catch (error) {
			setNotice({ tone: "error", text: describeError(error, "password") });
			setBusy(false);
		}
	}

	return (
		<form className="db-form" onSubmit={handleSubmit}>
			<label className="db-field">
				<span>New password</span>
				<input
					type="password"
					autoComplete="new-password"
					required
					minLength={MIN_PASSWORD_LENGTH}
					value={password}
					onChange={(event) => setPassword(event.target.value)}
				/>
			</label>
			<label className="db-field">
				<span>Repeat it</span>
				<input
					type="password"
					autoComplete="new-password"
					required
					value={confirm}
					onChange={(event) => setConfirm(event.target.value)}
				/>
			</label>
			<button type="submit" className="db-button" disabled={busy}>
				{busy ? busyLabel : submitLabel}
			</button>
			<NoticeLine notice={notice} />
		</form>
	);
}

/** Shown after following an invite link: choose a password to activate the account. */
export function AcceptInvitePanel({
	token,
	onDone,
}: {
	token: string;
	onDone: () => void;
}) {
	return (
		<Panel
			kicker="Client dashboard"
			title="Set up your account"
			intro="You've been invited to see your campaign results. Choose a password to finish setting up your account."
		>
			<PasswordForm
				submitLabel="Create account"
				busyLabel="Setting up…"
				onSubmit={async (password) => {
					const user = await acceptInvite(token, password);
					// acceptInvite() starts a browser session but doesn't write the
					// `nf_jwt` cookie the dashboard API reads, so log in once with the
					// new password to set it. If that fails, the account still exists
					// and the login form takes over.
					if (user.email) {
						await login(user.email, password).catch(() => undefined);
					}
					onDone();
				}}
			/>
		</Panel>
	);
}

/** Shown after following a password reset link (the user is already signed in). */
export function NewPasswordPanel({ onDone }: { onDone: () => void }) {
	return (
		<Panel
			kicker="Client dashboard"
			title="Choose a new password"
			intro="Your reset link worked. Set a new password to continue to your results."
		>
			<PasswordForm
				submitLabel="Save password"
				busyLabel="Saving…"
				onSubmit={async (password) => {
					await updateUser({ password });
					onDone();
				}}
			/>
		</Panel>
	);
}
