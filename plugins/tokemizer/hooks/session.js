import { AgentApiError, createAgentApi } from "./shared/api.js";
import { createWorkspaceApprovals, WORKSPACE_INPUTS } from "./shared/approval.js";
import { createHostAuth } from "./shared/auth.js";
import { DEFAULT_INPUTS, LOCAL_POLICY_TTL_MS, MAX_BYTES, RECHECK_AFTER_MS } from "./shared/contract.js";
import { formatStatus, statusOf } from "./shared/status.js";
import { relativeWorkspacePath } from "./shared/workspace-path.js";
import { normalized } from "./private-store.js";
export const ORIGIN = "https://www.tokemizer.com", HOST = "claude-code";
export const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, "0")).join("");
export const sha = async (s) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), n => n.toString(16).padStart(2, "0")).join("");
const fail = () => new Error("Tokemizer access changed.");
const same = (a, b) => /^[a-z]:/i.test(a) ? normalized(a).toLowerCase() === normalized(b).toLowerCase() : normalized(a) === normalized(b);
async function resolved(workspace, p, kind) { const s = await workspace.stat(p, { resolve: true }); if (!s.realPath || !same(s.realPath, p) || s.isLink || (kind && s.kind !== kind))
    throw fail(); return s; }
async function scope(workspace, cwd) {
    await resolved(workspace, cwd, "dir");
    let marker;
    for (let p = cwd; p; p = p.replace(/[/\\][^/\\]+$/, "")) {
        if (await workspace.exists(p + "/.git")) {
            marker = p;
            break;
        }
        if (!/[/\\][^/\\]+$/.test(p))
            break;
    }
    if (!marker)
        return { root: cwd, approvalRoot: cwd, git: false };
    await resolved(workspace, marker + "/.git");
    const { common, worktrees } = await workspace.repositoryInfo(cwd);
    if (common.exitCode !== 0 || worktrees.exitCode !== 0 || !worktrees.stdout.split("\0").some(x => x.startsWith("worktree ") && same(x.slice(9), marker)))
        throw fail();
    const commonDir = normalized(common.stdout.trim());
    if (!commonDir.endsWith("/.git"))
        throw fail();
    const approvalRoot = commonDir.slice(0, -5);
    await resolved(workspace, approvalRoot, "dir");
    return { root: cwd, approvalRoot, git: true };
}
async function verifySource(workspace, cwd, file, expected, compare, current) {
    try {
        const path = relativeWorkspacePath(file), s = await scope(workspace, cwd);
        let p = cwd;
        for (const part of path.split("/")) {
            if (p !== cwd && await workspace.exists(p + "/.git"))
                return false;
            p += "/" + part;
            await resolved(workspace, p);
        }
        if (s.git && !await workspace.isIncluded(cwd, path))
            return false;
        const st = await resolved(workspace, p, "file");
        if (st.size > MAX_BYTES)
            return false;
        if (compare) {
            if (!await current())
                return false;
            const read = await workspace.readSource(p, MAX_BYTES + 1);
            const buf = Uint8Array.from(atob(read), ch => ch.charCodeAt(0));
            if (buf.includes(0) || new TextDecoder("utf-8", { fatal: true }).decode(buf).replaceAll("\r\n", "\n") !== expected.replaceAll("\r\n", "\n"))
                return false;
        }
        const after = await resolved(workspace, p, "file");
        return st.size === after.size && st.mtimeMs === after.mtimeMs && await current();
    }
    catch {
        return false;
    }
}
let priorAccess;
let lastDelivery;
export function createSession({ cwd, io, workspace, files, sessionId, ask }) {
    let showLink = (_link) => { };
    const auth = createHostAuth({ host: HOST, origin: ORIGIN, io: { ...io, openUrl: async (link) => { await io.openUrl(link); showLink(link); } }, store: files.credentials });
    const approvals = createWorkspaceApprovals({ host: HOST, origin: ORIGIN, io, store: files.approvals, canonicalRoot: async (p) => (await scope(workspace, p)).approvalRoot, identity: auth.localIdentity, session: auth.credentials });
    async function identity() { const v = await auth.localIdentity(); return v ? v.account + ":" + v.installationId : ""; }
    async function access(expires, capability, force = false, signal, localChars = 0) {
        const g = await auth.credentials();
        if (!g)
            throw new AgentApiError("signed_out");
        if (Date.now() >= expires)
            throw new AgentApiError("timeout");
        const key = g.account + ":" + g.installationId;
        const credential = g.headers.Authorization ? { kind: "bearer", value: g.headers.Authorization.slice(7) } : { kind: "api_key", value: g.headers["X-API-Key"] };
        const api = createAgentApi(io, { host: HOST, origin: ORIGIN, credential });
        let access = priorAccess;
        if (force || access?.key !== key || Date.now() < access.at ||
            Date.now() - access.at >= (localChars ? LOCAL_POLICY_TTL_MS : RECHECK_AFTER_MS) ||
            (localChars && (!access.v.localPolicy || localChars > access.v.localMaxChars))) {
            const v = await api.access(expires, undefined, signal);
            if (v.account !== g.account)
                throw fail();
            access = priorAccess = { key, at: Date.now(), v };
        }
        if (await identity() !== key)
            throw fail();
        if (capability && access.v.paused.some(pause => pause === capability || pause === "*"))
            throw new AgentApiError("paused");
        return { api, info: access.v, key, grant: g };
    }
    async function status() {
        const key = await identity();
        let signedOut = false;
        const info = key ? await access(Date.now() + 3000, undefined, true).then(r => r.info).catch(error => {
            signedOut = error instanceof AgentApiError && error.reason === "signed_out";
            return null;
        }) : null;
        const current = signedOut ? "" : await identity();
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
        // Claude Code ends a command after seconds; approval keeps polling in the background.
        if (action === "login" || action === "sign_in") {
            const shown = new Promise(r => showLink = r), signIn = auth.signIn();
            void signIn.then(() => io.notify("Signed in to Tokemizer."), (e) => io.notify("Tokemizer sign-in did not finish: " + e.message + ". Run /tokemizer login again."));
            const link = await Promise.race([shown, signIn.then(() => "", () => "")]);
            return link ? "Open " + link + " and choose Allow access. Tokemizer confirms here when you are signed in." : "Tokemizer sign-in did not start. Run /tokemizer login again.";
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
            const v = await ask("Allow Tokemizer for " + d.root + "? Inputs: " + d.inputs.join(", ") + ". Strict mode: " + (d.strict ? "on" : "off") + ". Released optimizations count toward your plan.", ["Allow", "Cancel"]);
            return !signal?.aborted && v === "Allow";
        });
        return ok ? "Workspace settings saved." : "Workspace settings were not changed.";
    }
    return { io, cwd, identity, approvals, access, cmd, status, recordDelivery, sessionId,
        signIn(signal, display) {
            let code = "";
            showLink = link => display(code + ". Open " + link + " and choose Allow access.");
            return auth.signIn(signal, message => { code = message; });
        },
        verifySource: (file, text, compare, current) => verifySource(workspace, cwd, file, text, compare, current) };
}
