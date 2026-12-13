const CODE_FORMAT = /^[a-f0-9]{64}$/;

function hex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function inviteDigest(code: string | null): Promise<string | null> {
	if (code === null || !CODE_FORMAT.test(code)) return null;
	return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code))));
}

export async function makePollInvite() {
	const code = hex(crypto.getRandomValues(new Uint8Array(32)));
	return { id: crypto.randomUUID(), code, digest: await inviteDigest(code) };
}
