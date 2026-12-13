import { Link } from "./router";
import "./App.css";

const useCases = [
	{ label: "Down-ballot campaigns", text: "Ask what matters to constituents in a county, school board, or water district race." },
	{ label: "Municipalities & districts", text: "Gather resident input on service priorities, local projects, and proposed changes." },
	{ label: "Local organizations & PR firms", text: "Run polls for multiple clients without mixing their questions, responses, or exports." },
];

function FieldMark() {
	return <svg width="27" height="27" viewBox="0 0 28 28" fill="none" aria-hidden="true">
		<rect x="1" y="1" width="26" height="26" rx="6" stroke="currentColor" strokeWidth="1.6" />
		<path d="M7.5 14.5l4.1 4.1L21 9.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
	</svg>;
}

export default function App() {
	return (
		<div className="field-home">
			<header className="field-nav field-width">
				<Link className="field-wordmark" href="/"><FieldMark /> Civic Field</Link>
				<Link className="field-signin" href="/dashboard">Workspace sign in <span aria-hidden="true">↗</span></Link>
			</header>
			<main>
				<section className="field-hero field-width" aria-labelledby="field-title">
					<div className="field-intro">
						<p className="field-kicker"><span /> LOCAL POLLING, PRIVATE RESULTS</p>
						<h1 id="field-title">Ask the people<br className="field-break" /> <em>closest to it.</em></h1>
						<p className="field-lede">Build polls for local races, public services, and the issues that matter in your community. You decide who can respond; results stay in your client workspace.</p>
						<div className="field-actions">
							<Link className="field-button" href="/dashboard">Open your workspace <span aria-hidden="true">↗</span></Link>
							<Link className="field-text-link" href="/vote">Try the sample poll <span aria-hidden="true">→</span></Link>
						</div>
					</div>
					<div className="field-visual">
						<div className="field-ballot">
							<div className="field-ballot-bar"><span>Sample poll</span><span>01 / COMMUNITY INPUT</span></div>
							<p className="field-ballot-district">ALDER CREEK WATER DISTRICT</p>
							<h2>What should the water district prioritize next year?</h2>
							<ul>
								<li>Repair aging water mains</li>
								<li>Expand drought preparedness</li>
								<li>Improve water quality monitoring</li>
							</ul>
							<Link href="/vote" className="field-ballot-link">Open the sample ballot <span aria-hidden="true">↗</span></Link>
						</div>
					</div>
				</section>
				<section className="field-uses field-width" aria-labelledby="field-uses-title">
					<div className="field-uses-heading"><p className="field-kicker">WHO IT’S FOR</p><h2 id="field-uses-title">From water boards to county races</h2></div>
					<div className="field-use-grid">
						{useCases.map(({ label, text }) => <article key={label}><h3>{label}</h3><p>{text}</p></article>)}
					</div>
				</section>
			</main>
			<footer className="field-footer field-width">
				<span>Civic Field</span><span>Opinion polling, not official election voting.</span>
			</footer>
		</div>
	);
}
