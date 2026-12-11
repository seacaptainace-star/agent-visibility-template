// Reads the free-form `metadata` JSON of campaigns and options into the
// values the voting UI renders. Metadata is client-supplied, so everything
// here is defensive: unknown keys are ignored, wrong types are dropped, and
// colours, URLs and fonts are checked against strict patterns before they
// reach the DOM or CSS. Text is only ever rendered as text, never as HTML.
//
// Campaign metadata (gray-label branding for the client running the poll):
//   {
//     "client": "Larkspur Outdoor Co.",          // or branding.name
//     "tagline": "…",                             // or branding.tagline
//     "accentColor": "#c2552d",                   // or branding.accentColor
//     "branding": { "logoUrl": "https://…", "fontFamily": "Georgia" },
//     "disclosure": "Commissioned by … Conducted independently."
//   }
//
// Option metadata (per choice):
//   {
//     "description": "…",
//     "candidate": { "party": "Independent", "district": "4" },
//     "policyTags": ["housing", "transit"],
//     "branding": { "color": "#3f6f8f", "imageUrl": "https://…", "imageAlt": "…" }
//   }

export interface CampaignBranding {
	client: string | null;
	tagline: string | null;
	accentColor: string | null;
	logoUrl: string | null;
	/** A CSS font-family list for display type, already validated. */
	fontFamily: string | null;
	disclosure: string | null;
}

export interface CandidateParam {
	key: string;
	label: string;
	value: string;
}

export interface OptionDetails {
	description: string | null;
	candidate: CandidateParam[];
	policyTags: string[];
	color: string | null;
	imageUrl: string | null;
	imageAlt: string | null;
}

type Metadata = Record<string, unknown>;

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
// Font names, commas, spaces, quotes and hyphens only: nothing that could end
// the CSS value or pull in a URL.
const FONT_FAMILY = /^[a-z0-9 ,'"-]{1,120}$/i;
const MAX_TEXT = 400;
const MAX_PARAMS = 8;
const MAX_TAGS = 8;
const MAX_TAG_LENGTH = 40;

function record(value: unknown): Metadata {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Metadata)
		: {};
}

function text(value: unknown, max = MAX_TEXT): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim().replace(/\s+/g, " ");
	if (!trimmed) return null;
	return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function scalar(value: unknown): string | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		return value.toLocaleString();
	}
	if (typeof value === "boolean") return value ? "Yes" : "No";
	return text(value, 120);
}

function first<T>(...values: (T | null)[]): T | null {
	for (const value of values) if (value !== null) return value;
	return null;
}

export function safeColor(value: unknown): string | null {
	const color = text(value, 7);
	return color && HEX_COLOR.test(color) ? color : null;
}

/** Accepts https URLs and same-site paths; rejects everything else. */
export function safeImageUrl(value: unknown): string | null {
	const raw = text(value, 2048);
	if (!raw) return null;
	if (raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\")) {
		return raw;
	}
	try {
		const url = new URL(raw);
		return url.protocol === "https:" ? url.href : null;
	} catch {
		return null;
	}
}

function safeFontFamily(value: unknown): string | null {
	const font = text(value, 120);
	return font && FONT_FAMILY.test(font) ? font : null;
}

/** `partyName` / `party_name` / `party-name` → "Party name". */
export function humanizeKey(key: string): string {
	const words = key
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_-]+/g, " ")
		.trim()
		.toLowerCase();
	return words ? words[0].toUpperCase() + words.slice(1) : key;
}

function candidateParams(value: unknown): CandidateParam[] {
	const params: CandidateParam[] = [];
	for (const [key, raw] of Object.entries(record(value))) {
		if (params.length >= MAX_PARAMS) break;
		const display = Array.isArray(raw)
			? raw.map(scalar).filter((v): v is string => v !== null).join(", ") ||
				null
			: scalar(raw);
		if (display) params.push({ key, label: humanizeKey(key), value: display });
	}
	return params;
}

function policyTags(value: unknown): string[] {
	const raw = typeof value === "string" ? value.split(",") : value;
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const item of raw) {
		const tag = text(item, MAX_TAG_LENGTH);
		if (!tag || seen.has(tag.toLowerCase())) continue;
		seen.add(tag.toLowerCase());
		tags.push(tag);
		if (tags.length >= MAX_TAGS) break;
	}
	return tags;
}

export function readCampaignBranding(metadata: Metadata): CampaignBranding {
	const branding = record(metadata.branding);
	return {
		client: first(text(branding.name, 80), text(metadata.client, 80)),
		tagline: first(text(branding.tagline), text(metadata.tagline)),
		accentColor: first(
			safeColor(branding.accentColor),
			safeColor(metadata.accentColor),
		),
		logoUrl: first(safeImageUrl(branding.logoUrl), safeImageUrl(metadata.logoUrl)),
		fontFamily: first(
			safeFontFamily(branding.fontFamily),
			safeFontFamily(metadata.fontFamily),
		),
		disclosure: text(metadata.disclosure),
	};
}

export function readOptionDetails(metadata: Metadata): OptionDetails {
	const branding = record(metadata.branding);
	return {
		description: text(metadata.description),
		candidate: candidateParams(metadata.candidate),
		policyTags: policyTags(metadata.policyTags),
		color: safeColor(branding.color),
		imageUrl: safeImageUrl(branding.imageUrl),
		imageAlt: text(branding.imageAlt, 160),
	};
}
