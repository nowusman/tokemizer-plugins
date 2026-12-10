import { createAgentApi } from "./shared/api.js";
import { createWorkspaceApprovals, WORKSPACE_INPUTS } from "./shared/approval.js";
import { createHostAuth } from "./shared/auth.js";
import { DEFAULT_INPUTS } from "./shared/contract.js";
import { formatStatus, statusOf } from "./shared/status.js";
import { relativeWorkspacePath } from "./shared/workspace-path.js";
import { normalized, privateStores } from "./private-store.js";
export const ORIGIN = "https://www.tokemizer.com", HOST = "claude-code";
const API_PATHS = new Set([
    "/api/mcp/agent/drafts",
    "/api/mcp/agent/drafts/commit",
    "/api/v1/optimize",
    "/api/v1/optimize/commit",
    "/api/mcp/agent/oauth/device_authorization",
    "/api/mcp/agent/oauth/token",
    "/api/mcp/agent/oauth/disconnect",
    "/api/mcp/agent/oauth/workspace_confirmation",
    "/api/mcp/agent/oauth/workspace_confirmation/poll",
    "/api/mcp/agent/native-tools/expand_context",
]);
const GIT_OPTIONS = { timeoutMs: 1800, env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" } };
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
export const sha = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), n => n.toString(16).padStart(2, "0")).join("");
const fail = () => new Error("Tokemizer access changed.");
const same = (a, b) => /^[a-z]:/i.test(a) ? normalized(a).toLowerCase() === normalized(b).toLowerCase() : normalized(a) === normalized(b);
async function resolved($, p, kind) { const s = await $.fs.stat(p, { resolve: true }); if (!s.realPath || !same(s.realPath, p) || s.isLink || (kind && s.kind !== kind))
    throw fail(); return s; }
async function checkGitEnvironment($) {
    const overrides = await Promise.all([
        $.env.get("GIT_DIR"), $.env.get("GIT_WORK_TREE"), $.env.get("GIT_COMMON_DIR"),
        $.env.get("GIT_INDEX_FILE"), $.env.get("GIT_CONFIG_COUNT"),
        $.env.get("GIT_CONFIG_GLOBAL"), $.env.get("GIT_CONFIG_SYSTEM"),
    ]);
    if (overrides.some(Boolean))
        throw fail();
}
async function scope($, cwd) {
    await resolved($, cwd, "dir");
    let marker;
    for (let p = cwd; p; p = p.replace(/[/\\][^/\\]+$/, "")) {
        if (await $.fs.exists(p + "/.git")) {
            marker = p;
            break;
        }
        if (!/[/\\][^/\\]+$/.test(p))
            break;
    }
    if (!marker)
        return { root: cwd, approvalRoot: cwd, git: false };
    await resolved($, marker + "/.git");
    await checkGitEnvironment($);
    const r = await $.process.run(["git", "-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], GIT_OPTIONS);
    const worktrees = await $.process.run(["git", "-C", cwd, "worktree", "list", "--porcelain", "-z"], GIT_OPTIONS);
    if (r.exitCode !== 0 || worktrees.exitCode !== 0 || !worktrees.stdout.split("\0").some(x => x.startsWith("worktree ") && same(x.slice(9), marker)))
        throw fail();
    const common = normalized(r.stdout.trim());
    if (!common.endsWith("/.git"))
        throw fail();
    const approvalRoot = common.slice(0, -5);
    await resolved($, approvalRoot, "dir");
    return { root: cwd, approvalRoot, git: true };
}
export async function verifySource($, cwd, file, expected, compare = true, current = async () => true) {
    try {
        const path = relativeWorkspacePath(file), s = await scope($, cwd);
        let p = cwd;
        for (const part of path.split("/")) {
            if (p !== cwd && await $.fs.exists(p + "/.git"))
                return false;
            p += "/" + part;
            await resolved($, p);
        }
        if (s.git) {
            await checkGitEnvironment($);
            const ignored = await $.process.run(["git", "-C", cwd, "check-ignore", "--no-index", "--", "./" + path], GIT_OPTIONS);
            if (ignored.exitCode !== 1)
                return false;
        }
        const st = await resolved($, p, "file");
        if (st.size > 200000)
            return false;
        if (compare) {
            if (!await current())
                return false;
            const read = await $.fs.read(p, { as: "bytes", length: 200001 });
            const buf = Uint8Array.from(atob(read.base64), ch => ch.charCodeAt(0));
            if (buf.includes(0) || new TextDecoder("utf-8", { fatal: true }).decode(buf).replaceAll("\r\n", "\n") !== expected.replaceAll("\r\n", "\n"))
                return false;
        }
        const after = await resolved($, p, "file");
        return st.size === after.size && st.mtimeMs === after.mtimeMs && await current();
    }
    catch {
        return false;
    }
}
export function modIO($) {
    return {
        now: Date.now, notify: (s) => $.ui.toast(s),
        openUrl: async (link) => { if (new URL(link).origin !== ORIGIN)
            throw fail(); $.ui.toast("Open to confirm: " + link, { timeoutMs: 120000 }); },
        async fetch(url, init = {}) {
            const u = new URL(String(url));
            if (u.origin !== ORIGIN || u.username || u.password || u.hash || !API_PATHS.has(u.pathname))
                throw fail();
            const h = Object.fromEntries(new Headers(init.headers).entries());
            init.signal?.throwIfAborted();
            const r = await $.http.fetch(u.href, { method: init.method ?? "GET", headers: h, ...(init.body != null ? { body: String(init.body) } : {}), redirect: "manual", timeoutMs: 8000 });
            if (r.status >= 300 && r.status < 400)
                throw fail();
            return { ok: r.ok, status: r.status, headers: new Headers(r.headers), text: async () => r.text, json: async () => JSON.parse(r.text) };
        }
    };
}
let priorAccess;
let lastDelivery;
export async function modSession($) {
    const cwd = normalized(await $.session.cwd()), io = modIO($);
    // Keep no host event facade beyond its own hook lifetime.
    const files = await privateStores($);
    const auth = createHostAuth({ host: HOST, origin: ORIGIN, io, store: files.credentials });
    const approvals = createWorkspaceApprovals({ host: HOST, origin: ORIGIN, io, store: files.approvals, canonicalRoot: async (p) => (await scope($, p)).approvalRoot, identity: auth.localIdentity, session: auth.credentials });
    async function identity() { const v = await auth.localIdentity(); return v ? v.account + ":" + v.installationId : ""; }
    async function access(expires, capability, force = false) {
        const g = await auth.credentials();
        if (!g || Date.now() >= expires)
            throw fail();
        const key = g.account + ":" + g.installationId;
        const credential = g.headers.Authorization ? { kind: "bearer", value: g.headers.Authorization.slice(7) } : { kind: "api_key", value: g.headers["X-API-Key"] };
        const api = createAgentApi(io, { host: HOST, origin: ORIGIN, credential });
        if (force || priorAccess?.key !== key || Date.now() < priorAccess.at || Date.now() - priorAccess.at >= 300000) {
            const v = await api.access(expires);
            if (v.account !== g.account)
                throw fail();
            priorAccess = { key, at: Date.now(), v };
        }
        if (await identity() !== key || capability && priorAccess.v.paused.includes(capability))
            throw fail();
        return { api, info: priorAccess.v, key, grant: g };
    }
    async function status() {
        const key = await identity();
        const info = key ? await access(Date.now() + 3000, undefined, true).then(r => r.info).catch(() => null) : null;
        const current = await identity();
        const currentRecord = current && current === key ? await approvals.status(cwd) : null;
        return statusOf({ signedIn: !!current, approved: !!currentRecord, enabled: !!currentRecord,
            paused: !!currentRecord?.paused, strict: !!currentRecord?.strict, canHold: true,
            savedToday: current && current === key ? info?.savedToday : null,
            lastSuccess: current && lastDelivery?.key === current ? lastDelivery.at : null });
    }
    function recordDelivery(key) { lastDelivery = { key, at: new Date().toISOString() }; }
    async function cmd(action, signal) {
        if (!action || action === "status") {
            const state = await status();
            const { line, detail } = formatStatus(state);
            const hint = !state.signed_in ? "Run /tokemizer login." : state.missing === "approval" ? "Run /tokemizer on." : "";
            return [line, detail, hint].filter(Boolean).join("\n");
        }
        if (action === "login" || action === "sign_in") {
            await auth.signIn();
            return "Signed in to Tokemizer.";
        }
        if (action === "logout") {
            await auth.signOut();
            priorAccess = undefined;
            lastDelivery = undefined;
            return "Signed out of Tokemizer.";
        }
        if (!await identity())
            return "Sign in: /tokemizer login";
        if (action === "off" || action === "revoke") {
            await approvals[action === "off" ? "pause" : "revoke"](cwd);
            return action === "off" ? "Tokemizer is paused." : "Workspace approval revoked.";
        }
        if (!["on", "on all", "strict"].includes(action))
            return "Use /tokemizer status, on, on all, strict, off, revoke, login, logout or paste.";
        const old = await approvals.status(cwd), inputs = action === "on all" ? WORKSPACE_INPUTS : old?.inputs ?? DEFAULT_INPUTS;
        const ok = await approvals.approveWithPrompt(cwd, { inputs, strict: action === "strict" ? !old?.strict : !!old?.strict }, async (d) => {
            const v = await $.ui.ask("Allow Tokemizer for " + d.root + "? Inputs: " + d.inputs.join(", ") + ". Strict mode: " + (d.strict ? "on" : "off") + ". Released optimizations count toward your plan.", ["Allow", "Cancel"]);
            return !signal?.aborted && v === "Allow";
        });
        return ok ? "Workspace settings saved." : "Workspace settings were not changed.";
    }
    return { io, cwd, auth, identity, approvals, access, cmd, status, recordDelivery };
}
