import { Headers } from "./web.js";
import { PASTE_DEADLINE_MS } from "./shared/contract.js";
import { clearBashRecovery } from "./recovery.js";
import { catchPaste, openPastePane, pendingPasteMessage, renderAutoPaste, renderPaste, resetPaste, setAddToDraft, setAutomatic } from "./paste.js";
import { pasteCopy } from "./shared/paste-copy.js";
import { normalized, privateStores } from "./private-store.js";
import { createSession, ORIGIN } from "./session.js";
import { command, registry, workspaceApproval } from "./setup.js";
const GIT_ENV = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
// Today's saved tokens after this session's first saving, hidden while paused.
let saved = 0;
let paused = false;
let statusCredential;
// Keep calls on Claude's event-scoped capability object here. Other modules
// receive only the operations they need for the active item.
async function checkGitEnvironment($) {
    const overrides = await Promise.all([
        $.env.get("GIT_DIR"), $.env.get("GIT_WORK_TREE"), $.env.get("GIT_COMMON_DIR"),
        $.env.get("GIT_INDEX_FILE"), $.env.get("GIT_CONFIG_COUNT"),
        $.env.get("GIT_CONFIG_GLOBAL"), $.env.get("GIT_CONFIG_SYSTEM"),
    ]);
    if (overrides.some(Boolean))
        throw new Error("Tokemizer access changed.");
}
function workspaceAccess($) {
    return {
        exists: path => $.fs.exists(path),
        stat: (path, options) => $.fs.stat(path, options),
        readSource: async (path, length) => (await $.fs.read(path, { as: "bytes", length })).base64,
        async repositoryInfo(cwd) {
            await checkGitEnvironment($);
            const [common, worktrees] = await Promise.all([
                $.process.run(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, env: GIT_ENV, timeoutMs: 1800 }),
                $.process.run(["git", "worktree", "list", "--porcelain", "-z"], { cwd, env: GIT_ENV, timeoutMs: 1800 }),
            ]);
            return { common, worktrees };
        },
        async isIncluded(cwd, path) {
            await checkGitEnvironment($);
            const ignored = await $.process.run(["git", "check-ignore", "--no-index", "-z", "--stdin"], { cwd, env: GIT_ENV, timeoutMs: 1800, stdin: "./" + path + "\0" });
            return ignored.exitCode === 1;
        },
    };
}
async function openPrivateStores($) {
    const platform = (await $.session.info()).platform;
    const windows = platform === "windows";
    const base = windows ? await $.env.get("LOCALAPPDATA") : await $.env.get("HOME");
    return privateStores({
        exists: path => $.fs.exists(path),
        stat: (path, options) => $.fs.stat(path, options),
        read: path => $.fs.read(path),
        write: (path, text, options) => $.fs.write(path, text, options),
        rename: (from, to) => $.fs.rename(from, to),
        remove: (path, options) => $.fs.remove(path, options),
        userId: () => $.process.run(["/usr/bin/id", "-u"], { timeoutMs: 2000 }),
        ownership: path => platform === "macos"
            ? $.process.run(["/usr/bin/stat", "-f", "%u:%Lp", path], { timeoutMs: 2000 })
            : $.process.run(["/usr/bin/stat", "-c", "%u:%a", path], { timeoutMs: 2000 }),
        makeDirectory: path => $.process.run(["/bin/mkdir", "-p", "-m", "700", path], { timeoutMs: 2000 }),
        chmod: (path, mode) => $.process.run(["/bin/chmod", mode, path], { timeoutMs: 2000 }),
    }, windows, base);
}
// Only the endpoints used by sign-in, approval, preparation, and recovery can
// receive requests. Every native call names its complete destination.
function requestTokemizer($, route, method, headers, body) {
    switch (method + " " + route) {
        case "GET /api/mcp/agent/drafts":
        case "POST /api/mcp/agent/drafts":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts", { method, headers, body, redirect: "manual", timeoutMs: PASTE_DEADLINE_MS });
        case "GET /api/mcp/agent/drafts?local_policy=true":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts?local_policy=true", { method: "GET", headers, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/drafts/commit":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts/commit", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "GET /api/v1/optimize":
        case "POST /api/v1/optimize":
            return $.http.fetch("https://www.tokemizer.com/api/v1/optimize", { method, headers, body, redirect: "manual", timeoutMs: PASTE_DEADLINE_MS });
        case "GET /api/v1/optimize?local_policy=true":
            return $.http.fetch("https://www.tokemizer.com/api/v1/optimize?local_policy=true", { method: "GET", headers, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/v1/optimize/commit":
            return $.http.fetch("https://www.tokemizer.com/api/v1/optimize/commit", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/oauth/device_authorization":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/oauth/device_authorization", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/oauth/token":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/oauth/token", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/oauth/disconnect":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/oauth/disconnect", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/oauth/workspace_confirmation":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/oauth/workspace_confirmation", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/oauth/workspace_confirmation/poll":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/oauth/workspace_confirmation/poll", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/native-tools/expand_context":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/native-tools/expand_context", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        default:
            throw new Error("Tokemizer access changed.");
    }
}
function tokemizerIO($) {
    return {
        now: Date.now,
        notify: message => $.ui.toast(message),
        async openUrl(link) {
            if (new URL(link).origin !== ORIGIN)
                throw new Error("Tokemizer access changed.");
            $.ui.toast("Open to confirm: " + link, { timeoutMs: 60000 });
        },
        async fetch(url, init = {}) {
            const parsed = new URL(String(url));
            const method = init.method ?? "GET";
            if (parsed.origin !== ORIGIN || parsed.username || parsed.password || parsed.hash)
                throw new Error("Tokemizer access changed.");
            const headers = Object.fromEntries(new Headers(init.headers).entries());
            const body = init.body != null ? String(init.body) : undefined;
            init.signal?.throwIfAborted();
            const reply = await requestTokemizer($, parsed.pathname + parsed.search, method, headers, body);
            if (reply.status >= 300 && reply.status < 400)
                throw new Error("Tokemizer access changed.");
            // The shared client consumes only these response fields.
            return { ok: reply.ok, status: reply.status, headers: new Headers(reply.headers),
                text: async () => reply.text, json: async () => JSON.parse(reply.text) };
        },
    };
}
export function sessionFor($) {
    return async () => createSession({
        cwd: normalized(await $.session.cwd()),
        io: tokemizerIO($),
        workspace: workspaceAccess($),
        files: await openPrivateStores($),
        sessionId: () => $.session.id(),
        ask: (message, options) => $.ui.ask(message, options),
    });
}
function pasteHost($) {
    return {
        openSession: sessionFor($),
        async signOut() {
            try {
                await command(sessionFor($), "logout");
            }
            finally {
                clearBashRecovery();
                await refreshSaved($);
            }
        },
        openPaste: async () => (await $.ui.open({
            id: "tokemizer-paste", title: pasteCopy.title, focus: true, closeOnEscape: true, rows: 10,
        })).isPlaced,
        close: options => $.ui.close(options),
        copy: options => $.ui.copy(options),
        resolve: event => $.ui.resolve(event),
        toast: message => $.ui.toast(message),
        invalidate: () => $.ui.invalidate("ui.render"),
        saveAutomatic: enabled => $.store.set("automaticPaste", enabled),
        saveAddToDraft: enabled => $.store.set("addToDraft", enabled),
        appendDraft: async (text) => (await $.prompt.fill({ text, mode: "append" })).isFilled,
    };
}
export function savedLine() {
    return saved && !paused ? `Tokemizer · ${saved.toLocaleString("en-US")} saved` : undefined;
}
export async function refreshSaved($) {
    const approval = await workspaceApproval(sessionFor($), undefined, true);
    syncStatus(approval);
    saved = approval?.workspace === "approved" ? approval.today_saved_tokens ?? 0 : 0;
    $.ui.status(savedLine());
}
export function syncStatus(approval) {
    const changed = statusCredential !== approval?.credential_id;
    if (changed) {
        statusCredential = approval?.credential_id;
        saved = 0;
    }
    paused = approval?.workspace !== "approved";
    return changed;
}
export async function callTokemizerTool($, name, args, signal) {
    const fields = name === "tokemizer" ? ["action"]
        : ["handle", "contains", "start_line", "end_line", "start_column", "end_column", "source_version"];
    const input = Object.fromEntries(fields.filter(key => args[key] !== undefined).map(key => [key, args[key]]));
    try {
        return { result: await registry(sessionFor($)).call(name, input, signal) };
    }
    catch {
        return { deny: "Tokemizer could not complete this action." };
    }
}
export function register(on) {
    on("session.start", async ($, event, next) => {
        resetPaste();
        setAutomatic(await $.store.get("automaticPaste"));
        setAddToDraft(await $.store.get("addToDraft"));
        await $.command.register({ name: "tokemizer", description: "Tokemizer status, on, on all, off, revoke, login, logout or paste" });
        for (const t of await registry(sessionFor($)).list())
            await $.tool.register(t);
        return next(event);
    });
    on("tool.call", { tool: "mcp__tokemizer-context__expand_context" }, ($, event, next) => callTokemizerTool($, "expand_context", event, next.signal));
    on("tool.call", { tool: "mcp__tokemizer-context__tokemizer" }, ($, event, next) => callTokemizerTool($, "tokemizer", event, next.signal));
    on("command.run", { command: "tokemizer" }, async ($, tokemizerCommand, continueClaudeCommand) => {
        if (tokemizerCommand.command !== "tokemizer")
            return continueClaudeCommand(tokemizerCommand);
        const action = tokemizerCommand.args.trim().replace(/\s+/gu, " ");
        if (action === "paste")
            return await openPastePane(pasteHost($)) ? {} : { text: "Open Tokemizer Paste in an interactive Claude Code session." };
        const text = await command(sessionFor($), action, continueClaudeCommand.signal);
        if (action === "logout" || action === "off" || action === "revoke")
            clearBashRecovery();
        syncStatus(await workspaceApproval(sessionFor($)));
        $.ui.status(savedLine());
        return { text };
    }).catch(() => ({ text: "Tokemizer could not finish. Try again." }));
    on("ui.close", { id: "tokemizer-paste" }, ($, event, next) => {
        resetPaste();
        return next(event);
    });
    on("ui.render", { component: "Pane" }, ($, event, next) => event.requestId === "tokemizer-paste" ? renderPaste(pasteHost($), event) : next(event));
    on("ui.render", { component: "AbovePrompt" }, ($, event, next) => renderAutoPaste(pasteHost($), event) ?? next(event));
    on("prompt.edit", async ($, event, next) => {
        const caught = event.origin.kind === "composer" ? await catchPaste(pasteHost($), event, next.signal) : undefined;
        return caught ?? next(event);
    });
    on("prompt.submit", async (_$, event, next) => {
        const pending = event.origin.kind === "composer" && !event.command && pendingPasteMessage();
        return pending ? { drop: pending } : next(event);
    });
}
