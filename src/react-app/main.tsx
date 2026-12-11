import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App.tsx";
import VotePage from "./voting/VotePage.tsx";

const isVoteRoute = /^\/vote(\/|$)/.test(window.location.pathname);

createRoot(document.getElementById("root")!).render(
	<StrictMode>{isVoteRoute ? <VotePage /> : <App />}</StrictMode>,
);
