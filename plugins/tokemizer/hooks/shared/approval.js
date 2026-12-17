import { timeoutSignal } from "../web.js";
import { DEFAULT_INPUTS, contract } from "./contract.js";
export const WORKSPACE_INPUTS = [...DEFAULT_INPUTS, "prompt", "skill", "mention"];
const error = () => new Error("Workspace approval could not be verified.");
// Windows editor URIs and CLI paths can differ in drive case. Directory names can be case-sensitive.
const rootKey = (root) => root.replace(/^[a-z](?=:[\\/])/, drive => drive.toUpperCase());
const match = (a, b) => !!a && !!b && a.account === b.account && a.installationId === b.installationId;
const isInput = (v) => WORKSPACE_INPUTS.includes(v);
function choices(s) {
    const src = s.inputs ?? DEFAULT_INPUTS;
    if (!Array.isArray(src) || !src.length || !src.every(isInput) || (s.strict !== undefined && typeof s.strict !== "boolean"))
        throw error();
    return { inputs: [...new Set(src)].sort(), strict: s.strict === true };
}
function records(raw) {
    if (raw === null)
        return [];
    let value;
    try {
        value = JSON.parse(raw);
    }
    catch {
        throw error();
    }
    if (!Array.isArray(value) || value.some(r => !r || typeof r.root !== "string" || !r.root || typeof r.account !== "string" ||
        !r.account || !Array.isArray(r.inputs) || !r.inputs.length || !r.inputs.every(isInput) ||
        typeof r.strict !== "boolean" || typeof r.paused !== "boolean" ||
        ("revision" in r && (typeof r.revision !== "string" || !/^[0-9a-f]{32}$/.test(r.revision)))))
        throw error();
    const keys = value.map(r => JSON.stringify([r.account, r.root]));
    if (new Set(keys).size !== keys.length)
        throw error();
    return value;
}
const digest = (s) => Array.from(new Uint8Array(s), byte => byte.toString(16).padStart(2, "0")).join("");
const newRevision = () => digest(crypto.getRandomValues(new Uint8Array(16)).buffer);
const basename = (root) => {
    const name = root.split(/[/\\]/).filter(Boolean).pop() ?? "Workspace";
    if (/[:\p{C}]/u.test(name) || name === "." || name === ".." || name.length > 255)
        return "Workspace";
    return name;
};
function positive(n) { return typeof n === "number" && Number.isSafeInteger(n) && n > 0; }
export function createWorkspaceApprovals(c) {
    const url = new URL(c.origin), origin = url.origin;
    if (url.pathname !== "/" || url.search || url.hash || url.username || url.password ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))))
        throw error();
    const endpoint = origin + "/api/mcp/agent/oauth/workspace_confirmation";
    const sleep = c.sleep ?? ((ms) => new Promise(ok => setTimeout(ok, ms)));
    const reminders = new Set();
    async function context(folder) {
        const id = await c.identity();
        if (!id)
            return null;
        const root = rootKey(await c.canonicalRoot(folder));
        if (!root || /[\r\n\x00]/.test(root))
            throw error();
        const matches = (r) => r.account === id.account && rootKey(r.root) === root;
        const entries = records(await c.store.read()).filter(matches);
        // Conflicting or unstamped grants require a new explicit confirmation.
        const entry = entries.length === 1 ? entries[0] : null;
        const record = entry?.revision ? { ...entry, root, revision: entry.revision } : null;
        return { root, id, record, matches };
    }
    async function update(folder, expected, transform, compare = false) {
        return c.store.locked(async () => {
            const fresh = await context(folder);
            if (!fresh || !match(fresh.id, expected.id) || fresh.root !== expected.root ||
                (compare && JSON.stringify(fresh.record) !== JSON.stringify(expected.record)))
                throw error();
            const all = records(await c.store.read()).filter(r => !fresh.matches(r));
            const record = transform(fresh.record);
            if (record)
                all.push(record);
            await c.store.write(JSON.stringify(all));
        });
    }
    const grant = (s, sel) => ({ root: s.root, account: s.id.account, inputs: [...sel.inputs], strict: sel.strict, paused: false, revision: newRevision() });
    async function post(path, payload, id) {
        const auth = await c.session();
        if (!match(auth, id) || !auth?.headers.Authorization?.startsWith("Bearer "))
            throw error();
        return c.io.fetch(endpoint + path, { method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
            headers: { Authorization: auth.headers.Authorization, "Content-Type": "application/json", "X-Tokemizer-Client": `${c.host}/${contract.version}` },
            body: JSON.stringify(payload), signal: timeoutSignal(8000) });
    }
    async function change(folder, action) {
        const s = await context(folder);
        if (!s)
            return false;
        if (!s.record)
            return false;
        await update(folder, s, old => {
            if (!old)
                throw error();
            if (action === "revoke")
                return null;
            const paused = action === "pause";
            return old.paused === paused ? old : { ...old, paused, revision: newRevision() };
        }, true);
        return true;
    }
    return {
        async status(folder) { return (await context(folder))?.record ?? null; },
        async isAllowed(folder, input) {
            try {
                const s = await context(folder);
                return !!s?.record && !s.record.paused && s.record.inputs.includes(input);
            }
            catch {
                return false;
            }
        },
        /** Only the trusted host's native user-interaction callback may approve. No model field for 'approved'. */
        async approveWithPrompt(folder, selection, prompt) {
            const s = await context(folder);
            if (!s)
                return false;
            const sel = choices(selection);
            if (await prompt(grant(s, sel)) !== true)
                return false;
            await update(folder, s, () => grant(s, sel), true);
            return true;
        },
        async startBrowserApproval(folder, selection = {}) {
            const s = await context(folder);
            if (!s)
                throw error();
            const sel = choices(selection), nonce = digest(crypto.getRandomValues(new Uint8Array(16)).buffer);
            const scope_hash = digest(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([nonce, s.root, sel.inputs, sel.strict]))));
            const response = await post("", { installation_id: s.id.installationId, scope_hash, workspace_name: basename(s.root), ...sel }, s.id);
            if (!response.ok)
                throw error();
            const d = await response.json(), verification = new URL(d.verification_uri_complete);
            if (verification.origin !== origin || verification.username || verification.password ||
                typeof d.confirmation_code !== "string" || !d.confirmation_code || !positive(d.expires_in) || !positive(d.interval))
                throw error();
            const expires = c.io.now() + Math.min(d.expires_in, 600) * 1000, delay = d.interval * 1000;
            await c.io.openUrl(verification.href);
            let started = false;
            return { message: contract.notices.confirm, async waitForDecision() {
                    if (started)
                        throw error();
                    started = true;
                    while (c.io.now() + delay < expires) {
                        await sleep(delay);
                        if (c.io.now() >= expires)
                            return false;
                        const r = await post("/poll", { confirmation_code: d.confirmation_code, installation_id: s.id.installationId }, s.id);
                        const proof = await r.json();
                        if (r.status === 400 && proof.error === "authorization_pending")
                            continue;
                        if (!r.ok || proof.approved !== true)
                            return false;
                        if (proof.account !== s.id.account || proof.installation_id !== s.id.installationId || proof.scope_hash !== scope_hash)
                            throw error();
                        await update(folder, s, () => grant(s, sel), true);
                        return true;
                    }
                    return false;
                } };
        },
        pause: (folder) => change(folder, "pause"), resume: (folder) => change(folder, "resume"), revoke: (folder) => change(folder, "revoke"),
        /** Automatic hooks must never call this with a UI callback; use their session-start notice instead. */
        async shouldOfferApproval(folder) {
            const s = await context(folder);
            if (!s || s.record)
                return false;
            const key = JSON.stringify([s.id.account, s.root]);
            if (reminders.has(key))
                return false;
            reminders.add(key);
            return true;
        },
    };
}
