import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import { useRoute } from "./router.tsx";
import VotePage from "./voting/VotePage.tsx";

const HOME_TITLE = document.title;

function AppRouter() {
	const route = useRoute();

	useEffect(() => {
		// The poll page sets its own title once the campaign has loaded.
		if (route.name === "home") document.title = HOME_TITLE;
	}, [route.name]);

	if (route.name === "home") return <App />;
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
