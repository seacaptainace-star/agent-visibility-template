import { useState } from "react";

const STORAGE_KEY = "votes.voterId";

function generateId(): string {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return `voter-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function readOrCreateId(): string {
	try {
		const stored = window.localStorage.getItem(STORAGE_KEY)?.trim();
		if (stored && stored.length <= 200) return stored;
		const id = generateId();
		window.localStorage.setItem(STORAGE_KEY, id);
		return id;
	} catch {
		// Storage is blocked (e.g. some private modes): the id lasts for this
		// page view only, so previous votes can't be recognised after a reload.
		return generateId();
	}
}

/**
 * The id votes are stored under. Uses `explicitId` when the host app knows who
 * the user is; otherwise an anonymous id kept in this browser's localStorage,
 * so the same visitor is recognised (and their earlier votes highlighted) on
 * every visit.
 */
export function useVoterId(explicitId?: string): string {
	const [anonymousId] = useState(readOrCreateId);
	const trimmed = explicitId?.trim();
	return trimmed ? trimmed : anonymousId;
}
