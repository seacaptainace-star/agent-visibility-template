// Converts campaign and option metadata to and from the admin portal's forms.
// The forms cover the keys the poll page renders (see ../voting/metadata.ts).
// Saving a form only touches those keys: anything else stored in the metadata
// (custom keys a client relies on) is kept as it is.

type Metadata = Record<string, unknown>;

function record(value: unknown): Metadata {
	return value && typeof value === "object" && !Array.isArray(value)
		? { ...(value as Metadata) }
		: {};
}

function str(value: unknown): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return "";
}

function setOrDelete(target: Metadata, key: string, value: string) {
	const trimmed = value.trim();
	if (trimmed) target[key] = trimmed;
	else delete target[key];
}

export interface CampaignForm {
	client: string;
	tagline: string;
	accentColor: string;
	logoUrl: string;
	fontFamily: string;
	disclosure: string;
}

export function campaignForm(metadata: Metadata): CampaignForm {
	const branding = record(metadata.branding);
	const pick = (...values: unknown[]) => values.map(str).find((v) => v.trim() !== "") ?? "";
	return {
		client: pick(branding.name, metadata.client),
		tagline: pick(branding.tagline, metadata.tagline),
		accentColor: pick(branding.accentColor, metadata.accentColor),
		logoUrl: pick(branding.logoUrl, metadata.logoUrl),
		fontFamily: pick(branding.fontFamily, metadata.fontFamily),
		disclosure: str(metadata.disclosure),
	};
}

/** Writes the form into a copy of `metadata`, keeping every other key. */
export function applyCampaignForm(metadata: Metadata, form: CampaignForm): Metadata {
	const next = record(metadata);
	const branding = record(next.branding);
	// The page lets these keys live in two places; keep one copy of each so the
	// value in the form is the one that shows.
	for (const key of ["name", "tagline", "accentColor"]) delete branding[key];
	delete next.logoUrl;
	delete next.fontFamily;
	setOrDelete(next, "client", form.client);
	setOrDelete(next, "tagline", form.tagline);
	setOrDelete(next, "accentColor", form.accentColor);
	setOrDelete(next, "disclosure", form.disclosure);
	setOrDelete(branding, "logoUrl", form.logoUrl);
	setOrDelete(branding, "fontFamily", form.fontFamily);
	if (Object.keys(branding).length > 0) next.branding = branding;
	else delete next.branding;
	return next;
}

export interface OptionForm {
	title: string;
	description: string;
	tags: string;
	color: string;
	imageUrl: string;
	imageAlt: string;
	/** One "Label: value" per line, stored as metadata.candidate. */
	details: string;
}

export const EMPTY_OPTION_FORM: OptionForm = {
	title: "",
	description: "",
	tags: "",
	color: "",
	imageUrl: "",
	imageAlt: "",
	details: "",
};

export function optionForm(title: string, metadata: Metadata): OptionForm {
	const branding = record(metadata.branding);
	const tags = Array.isArray(metadata.policyTags)
		? metadata.policyTags.map(str).filter(Boolean).join(", ")
		: str(metadata.policyTags);
	const details = Object.entries(record(metadata.candidate))
		.map(([key, value]) => {
			const shown = Array.isArray(value) ? value.map(str).filter(Boolean).join(", ") : str(value);
			return shown ? `${key}: ${shown}` : null;
		})
		.filter((line): line is string => line !== null)
		.join("\n");
	return {
		title,
		description: str(metadata.description),
		tags,
		color: str(branding.color),
		imageUrl: str(branding.imageUrl),
		imageAlt: str(branding.imageAlt),
		details,
	};
}

export function applyOptionForm(metadata: Metadata, form: OptionForm): Metadata {
	const next = record(metadata);
	setOrDelete(next, "description", form.description);

	const tags = form.tags
		.split(",")
		.map((tag) => tag.trim())
		.filter(Boolean);
	if (tags.length > 0) next.policyTags = tags;
	else delete next.policyTags;

	const candidate: Metadata = {};
	for (const line of form.details.split("\n")) {
		const at = line.indexOf(":");
		if (at <= 0) continue;
		const key = line.slice(0, at).trim();
		const value = line.slice(at + 1).trim();
		if (key && value) candidate[key] = value;
	}
	if (Object.keys(candidate).length > 0) next.candidate = candidate;
	else delete next.candidate;

	const branding = record(next.branding);
	setOrDelete(branding, "color", form.color);
	setOrDelete(branding, "imageUrl", form.imageUrl);
	setOrDelete(branding, "imageAlt", form.imageAlt);
	if (Object.keys(branding).length > 0) next.branding = branding;
	else delete next.branding;
	return next;
}
