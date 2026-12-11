import { useMemo } from "react";

const KEY_PREFIX = "votes.voterId.";
// Before ids were scoped per campaign, one id was shared by every campaign.
const LEGACY_KEY = "votes.voterId";

function generateId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `voter-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function valid(id: string | null | undefined): string | null {
	const trimmed = id?.trim();
	return trimmed && trimmed.length <= 200 ? trimmed : null;
}

function readOrCreateId(campaignId: number): string {
	try {
		const storage = window.localStorage;
		const key = `${KEY_PREFIX}${campaignId}`;
		const stored = valid(storage.getItem(key));
		if (stored) return stored;
		// A browser that voted before ids were scoped keeps its old id for the
		// first campaign it opens (so earlier votes stay highlighted there),
		// then retires it so it is never reused for another campaign.
		const id = valid(storage.getItem(LEGACY_KEY)) ?? generateId();
		storage.setItem(key, id);
		storage.removeItem(LEGACY_KEY);
		return id;
	} catch {
		// Storage is blocked (e.g. some private modes): the id lasts for this
		// page view only, so previous votes can't be recognised after a reload.
		return generateId();
	}
}

/**
 * The id votes are stored under. Uses `explicitId` when the host app knows who
 * the user is. Otherwise uses an anonymous id kept in this browser's
 * localStorage, one per campaign: the same visitor is recognised (and their
 * earlier votes highlighted) on every visit, but their votes in different
 * clients' campaigns can't be linked to each other through a shared id.
 */
export function useVoterId(campaignId: number, explicitId?: string): string {
	const anonymousId = useMemo(() => readOrCreateId(campaignId), [campaignId]);
	const trimmed = explicitId?.trim();
	return trimmed ? trimmed : anonymousId;
}
