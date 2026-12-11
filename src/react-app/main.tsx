import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { useAuthCallback } from "./auth/identity.ts";
import DashboardPage from "./dashboard/DashboardPage.tsx";
import { dashboardPath, navigate, useRoute } from "./router.tsx";
import VotePage from "./voting/VotePage.tsx";

const HOME_TITLE = document.title;

function AppRouter() {
	const route = useRoute();
	// Links in Identity emails (invites, password resets) open the site with a
	// token in the URL hash. Finish that step, then continue on the dashboard.
	const processingAuthLink = useAuthCallback(() =>
		navigate(dashboardPath(), { replace: true }),
	);

	useEffect(() => {
		// The poll and dashboard pages set their own titles.
		if (route.name === "home") document.title = HOME_TITLE;
	}, [route.name]);

	if (processingAuthLink) {
		return (
			<p className="auth-callback" role="status">
				Checking your link…
			</p>
		);
	}
	if (route.name === "home") return <App />;
	if (route.name === "admin") {
		return <DashboardPage campaignId={null} admin={route.page} />;
	}
	if (
		route.name === "dashboard" ||
		route.name === "dashboard-campaign" ||
		route.name === "dashboard-invalid"
	) {
		return (
			<DashboardPage
				campaignId={
					route.name === "dashboard"
						? null
						: route.name === "dashboard-campaign"
							? route.campaignId
							: "invalid"
				}
			/>
		);
	}
	return (
		<VotePage
			campaignId={route.name === "poll" ? route.campaignId : null}
			key={route.name === "poll" ? route.campaignId : "invalid"}
		/>
	);
}

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<AppRouter />
	</StrictMode>,
);
