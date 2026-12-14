import { Headers } from "./web.js";
import { rememberBash, clearBashRecovery } from "./recovery.js";
import { catchPaste, pendingPasteMessage, renderAutoPaste, renderPaste, resetPaste, setAddToDraft, setAutomatic, setPasteSignedIn } from "./paste.js";
import { pasteCopy } from "./shared/paste-copy.js";
import { warmPasteTokenizer } from "./shared/reduce.js";
import { normalized, privateStores } from "./private-store.js";
import { createSession, ORIGIN, uid } from "./session.js";
import { command, prepareItem, registry, WINDOWS_PATH, within, workspaceApproval } from "./setup.js";
const WITHHELD = "Tokemizer could not prepare the Bash output. The command already ran. Do not rerun it automatically.";
const WITHHELD_SKILL = { text: "Tokemizer could not prepare this skill or command. Ask the user to retry." };
const WITHHELD_ATTACHMENT = "Tokemizer could not verify or prepare this file. Ask the user to attach it again.";
const WITHHELD_READ = "Tokemizer could not verify or prepare this file. Use Read with an explicit range for the exact lines needed.";
const PREPARED_SOURCE = "Prepared source view:\n";
const READ_HEADER = "<system-reminder>\nCalled the Read tool with the following input: ";
const READ_BODY = "<system-reminder>\nResult of calling the Read tool:\n";
const REMINDER_END = "\n</system-reminder>";
const MAX_DENIAL_CHARS = 4096;
const PREPARE_DEADLINE_MS = 3_000;
const GIT_ENV = { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
// The `agent_capabilities.json` row the publisher pauses for each input.
const CAPABILITY = {
    output: "claude-code-bash",
    read: "claude-code-log-read",
    prompt: "claude-code-prompt",
    skill: "claude-code-skill",
    mention: "claude-code-log-attachment",
};
const noticed = new Set();
let offered = false;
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
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts", { method, headers, body, redirect: "manual", timeoutMs: 8000 });
        case "GET /api/mcp/agent/drafts?local_policy=true":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts?local_policy=true", { method: "GET", headers, redirect: "manual", timeoutMs: 8000 });
        case "POST /api/mcp/agent/drafts/commit":
            return $.http.fetch("https://www.tokemizer.com/api/mcp/agent/drafts/commit", { method: "POST", headers, body, redirect: "manual", timeoutMs: 8000 });
        case "GET /api/v1/optimize":
        case "POST /api/v1/optimize":
            return $.http.fetch("https://www.tokemizer.com/api/v1/optimize", { method, headers, body, redirect: "manual", timeoutMs: 8000 });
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
function sessionFor($) {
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
        openPaste: () => openPastePane($),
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
async function openPastePane($) {
    const session = await sessionFor($)();
    setPasteSignedIn(Boolean(await session.identity()));
    const opened = await $.ui.open({ id: "tokemizer-paste", title: pasteCopy.title, focus: true, closeOnEscape: true, rows: 10 });
    if (opened.isPlaced) {
        void warmPasteTokenizer().catch(() => { });
        void session.status().then(state => {
            setPasteSignedIn(state.signed_in);
            $.ui.invalidate("ui.render");
        }).catch(() => { });
    }
    return opened.isPlaced;
}
function savedLine() {
    return saved && !paused ? `Tokemizer · ${saved.toLocaleString("en-US")} saved` : undefined;
}
async function refreshSaved($) {
    const approval = await workspaceApproval(sessionFor($), undefined, true);
    syncStatus(approval);
    saved = approval?.workspace === "approved" ? approval.today_saved_tokens ?? 0 : 0;
    $.ui.status(savedLine());
}
function syncStatus(approval) {
    if (statusCredential !== approval?.credential_id) {
        statusCredential = approval?.credential_id;
        saved = 0;
        offered = false;
        noticed.clear();
    }
    paused = approval?.workspace !== "approved";
}
function statusText(approval, name) {
    if (!approval)
        return "Tokemizer could not read its status. Try again.";
    if (!approval.signed_in)
        return "Tokemizer is signed out. Sign in: /tokemizer login";
    if (approval.workspace === "off")
        return `Tokemizer is off for ${name}. Run /tokemizer on to enable workspace tools. Released optimizations count toward your plan.`;
    if (approval.workspace === "paused")
        return `Tokemizer is paused for ${name}. Resume: /tokemizer on`;
    return `Tokemizer is on for ${name}` + (approval.today_saved_tokens == null ? "" : ` · ${approval.today_saved_tokens.toLocaleString("en-US")} tokens saved today`);
}
function eligiblePrompt(event) {
    // The interactive clipboard carries no action identity. Paste alone owns composer input.
    return event.origin.kind === "sdk"
        && !event.command && !event.isMeta && !event.attachments?.length && !event.context?.length
        && !!event.text.trim() && !event.text.trimStart().startsWith("/")
        && !/(?:^|\s)@/u.test(event.text);
}
function failedPrompt(event, signal) {
    if (signal.aborted)
        return { drop: "Tokemizer preparation cancelled." };
    // Claude Code returns dropped composer submissions to the draft.
    const retry = event.origin.kind === "composer" ? "Review your draft and try again." : "Resubmit the original text to try again.";
    return { drop: `Tokemizer held this prompt because your privacy settings require prepared text. ${retry}` };
}
function covers(approval, input) {
    return approval?.signed_in === true && approval.workspace === "approved" && approval.inputs.includes(input);
}
/** The session folder's relative path to `path`, which the runtime checks again before reading it. */
async function workspaceFile($, path) {
    if (typeof path !== "string" || path.includes("\0"))
        return;
    const root = normalized(await $.session.cwd()) + "/";
    const file = normalized(path);
    const inside = WINDOWS_PATH.test(root) ? file.toLowerCase().startsWith(root.toLowerCase()) : file.startsWith(root);
    const relative = inside ? file.slice(root.length) : "";
    return relative && !relative.split("/").includes("..") ? relative : undefined;
}
function projectSkill(event) {
    return event.source === "projectSettings" ? event.path : undefined;
}
function attachmentParts(event) {
    if (event.origin.kind !== "engine" || event.message.type !== "attachment" || event.message.name !== "file"
        || event.message.content.length !== 2)
        return;
    const [lead, body] = event.message.content;
    if (lead?.type !== "text" || typeof lead.text !== "string" || !lead.text.startsWith(READ_HEADER) || !lead.text.endsWith(REMINDER_END)
        || body?.type !== "text" || typeof body.text !== "string")
        return;
    try {
        // Only a whole-file attachment names the path alone.
        const input = JSON.parse(lead.text.slice(READ_HEADER.length, -REMINDER_END.length));
        if (Object.keys(input).join() !== "file_path")
            return;
        return { lead, body, rendered: body.text, path: input.file_path };
    }
    catch {
        return;
    }
}
function numberedText(body) {
    const lines = body.replaceAll("\r\n", "\n").split("\n");
    for (const [index, line] of lines.entries()) {
        const tab = line.indexOf("\t");
        if (tab < 0 || line.slice(0, tab).trim() !== String(index + 1))
            return;
        lines[index] = line.slice(tab + 1);
    }
    return lines.join("\n");
}
function replaceAttachmentBody(event, parts, body) {
    const text = "<system-reminder>\n" + body + REMINDER_END;
    return { ...event, message: { ...event.message, content: [parts.lead, { ...parts.body, text }] } };
}
// Runs after the saving is committed, so only a changed approval, not the deadline, withholds it.
async function stillApprovedBash($, initial, signal) {
    if (signal.aborted)
        return false;
    const approval = await workspaceApproval(sessionFor($));
    return !signal.aborted && covers(approval, "output") &&
        approval.credential_id === initial.credential_id && approval.approval_generation === initial.approval_generation;
}
function withBashRecovery(body, source, stream, extraLength = 0) {
    if (!body.recovery || body.text === source)
        return body.text;
    const handle = rememberBash(body.recovery, source, uid().slice(0, 32), Date.now(), stream);
    const note = "\n[Tokemizer exact recovery: " + handle + "]";
    // The note is adapter overhead, not part of the optimizer's receipt. For tiny savings
    // don't add it to the model input; the session-scoped latest alias still recovers lines.
    return (body.saved ?? 0) > 2 * note.length && (!extraLength || body.text.length + extraLength + note.length <= MAX_DENIAL_CHARS)
        ? body.text + note : body.text;
}
function exitCodeLine(result) {
    return result.isError
        ? /^Exit code [1-9]\d{0,9}(?=\r?\n|$)/u.exec(result.text ?? "")?.[0] ?? ""
        : "";
}
async function folderName($) {
    return normalized(await $.session.cwd()).split("/").at(-1) ?? "";
}
/** The approval when it covers `input`. The first use signed out or in an unapproved folder shows the next step once. */
async function approvedFor($, input, expires = Date.now() + PREPARE_DEADLINE_MS) {
    const approval = await workspaceApproval(sessionFor($), expires);
    const previous = savedLine();
    syncStatus(approval);
    if (approval && (!approval.signed_in || approval.workspace === "off") && !offered) {
        offered = true;
        $.ui.status(statusText(approval, await within(folderName($), expires).catch(() => "this workspace")));
    }
    else if (previous !== savedLine()) {
        $.ui.status(savedLine());
    }
    return covers(approval, input) ? approval : undefined;
}
async function strictFor($, input) {
    const approval = await workspaceApproval(sessionFor($));
    return covers(approval, input) && approval.strict;
}
async function prepare($, input, text, signal, approval, file, expires = Date.now() + PREPARE_DEADLINE_MS, callId) {
    const prepared = await prepareItem(sessionFor($), { input, text, signal, approval, file, expires, callId, capability: CAPABILITY[input] });
    if ("text" in prepared && prepared.text !== text)
        void refreshSaved($).catch(() => { });
    if ("reason" in prepared && (!prepared.original || approval.strict) && !signal.aborted && input !== "prompt" && !noticed.has("held")) {
        noticed.add("held");
        $.ui.toast("Tokemizer held one item because it could not deliver prepared text under your privacy settings. Other work can continue.");
    }
    if ("reason" in prepared && !noticed.has(prepared.reason)) {
        noticed.add(prepared.reason);
        if (prepared.reason === "quota") {
            void Promise.resolve().then(() => $.ui.toast(`Tokemizer paused: usage limit reached. Your tools keep working. https://www.tokemizer.com/subscription`)).catch(() => { });
        }
        else if (prepared.reason === "signed_out") {
            $.ui.toast("Tokemizer is signed out. Sign in: /tokemizer login");
        }
    }
    return prepared;
}
async function callTokemizerTool($, name, args, signal) {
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
            return await openPastePane($) ? {} : { text: "Open Tokemizer Paste in an interactive Claude Code session." };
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
    // Default mode passes an unprepared item through unless the server denied its original.
    const held = (prepared, strict) => "reason" in prepared && (strict || !prepared.original);
    const pendingReads = new Map();
    const readKey = (agentId, id) => `${agentId ?? ""}\0${id}`;
    const wholeRead = (event) => event.offset === undefined && event.limit === undefined && event.pages === undefined;
    function pendingReadParts(event) {
        if (!pendingReads.size || event.origin.kind !== "tool" || event.origin.tool !== "Read")
            return [];
        return event.message.content.flatMap((part, index) => {
            if (part.type !== "tool_result" || typeof part.tool_use_id !== "string")
                return [];
            const key = readKey(event.agentId, part.tool_use_id);
            const file = pendingReads.get(key);
            return file === undefined ? [] : [{ part, index, key, file }];
        });
    }
    on("prompt.submit", async ($, event, next) => {
        const pending = event.origin.kind === "composer" && !event.command && pendingPasteMessage();
        if (pending)
            return { drop: pending };
        if (!eligiblePrompt(event))
            return next(event);
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const approval = await approvedFor($, "prompt", expires);
        if (!approval)
            return next(event);
        const prepared = await prepare($, "prompt", event.text, next.signal, approval, undefined, expires);
        if (next.signal.aborted || held(prepared, approval.strict))
            return failedPrompt(event, next.signal);
        return next("text" in prepared && prepared.text !== event.text ? { ...event, text: prepared.text } : event);
    }).catch(async ($, event, next) => {
        if (next.called || !eligiblePrompt(event) || !await strictFor($, "prompt"))
            return next(event);
        return failedPrompt(event, next.signal);
    });
    on("skill.prompt", async ($, event, next) => {
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const path = projectSkill(event);
        if (next.origin.plugin !== "engine" || await within(workspaceFile($, path), expires).catch(() => undefined) === undefined)
            return next(event);
        const approval = await approvedFor($, "skill", expires);
        if (!approval)
            return next(event);
        const realPath = await within($.fs.stat(path, { resolve: true }), expires).then(record => record.realPath, () => undefined);
        // A linked skill file may lead outside the workspace, so it stays native.
        if (!realPath || normalized(realPath) !== normalized(path))
            return approval.strict ? WITHHELD_SKILL : next(event);
        const prepared = await prepare($, "skill", event.text, next.signal, approval, await workspaceFile($, path), expires);
        if (held(prepared, approval.strict))
            return WITHHELD_SKILL;
        return next("text" in prepared && prepared.text !== event.text ? { ...event, text: prepared.text } : event);
    }).catch(async ($, event, next) => {
        if (next.called || next.origin.plugin !== "engine" || !projectSkill(event) || !await strictFor($, "skill")) {
            return next(event);
        }
        return WITHHELD_SKILL;
    });
    on("session.append", { door: "attachment" }, async ($, event, next) => {
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const parts = next.origin.plugin === "engine" ? attachmentParts(event) : undefined;
        const file = parts && await within(workspaceFile($, parts.path), expires).catch(() => undefined);
        if (!parts || file === undefined)
            return next(event);
        const approval = await approvedFor($, "mention", expires);
        if (!approval)
            return next(event);
        const { rendered } = parts;
        const source = rendered.startsWith(READ_BODY) && rendered.endsWith(REMINDER_END)
            ? numberedText(rendered.slice(READ_BODY.length, -REMINDER_END.length)) : undefined;
        const prepared = source === undefined
            ? { reason: "unsupported", original: true }
            : await prepare($, "mention", source, next.signal, approval, file, expires);
        if (held(prepared, approval.strict))
            return next(replaceAttachmentBody(event, parts, WITHHELD_ATTACHMENT));
        if (!("text" in prepared) || prepared.text.replaceAll("\r\n", "\n") === source)
            return next(event);
        return next(replaceAttachmentBody(event, parts, PREPARED_SOURCE + prepared.text));
    }).catch(async ($, event, next) => {
        const parts = next.called || next.origin.plugin !== "engine" ? undefined : attachmentParts(event);
        if (!parts || !await strictFor($, "mention"))
            return next(event);
        return next(replaceAttachmentBody(event, parts, WITHHELD_ATTACHMENT));
    });
    on("tool.call", { tool: "Read" }, async ($, event, next) => {
        if (next.origin.plugin !== "engine" || !event.tool_use_id || !wholeRead(event))
            return next(event);
        const result = await next(event);
        if (result.deny !== undefined || result.isError || result.result.type !== "text")
            return result;
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const file = await within(workspaceFile($, event.file_path), expires).catch(() => undefined);
        if (file === undefined)
            return result;
        const read = result.result.file;
        // A truncated or partial Read is never prepared, so it stays native.
        if (result.ref === undefined || await within(workspaceFile($, read.filePath), expires).catch(() => undefined) !== file || read.startLine !== 1
            || read.numLines !== read.totalLines || read.truncatedByTokenCap)
            return result;
        // The native result carries the file record. Replace only its saved model-facing text.
        pendingReads.set(readKey(event.agentId, event.tool_use_id), file);
        return result;
    }).catch(async ($, event, next) => {
        if (next.origin.plugin !== "engine" || !wholeRead(event) || await workspaceFile($, event.file_path) === undefined
            || !await strictFor($, "read"))
            return next(event);
        return { deny: WITHHELD_READ };
    });
    on("session.append", { door: "tool-result" }, async ($, event, next) => {
        if (next.origin.plugin !== "engine")
            return next(event);
        const matches = pendingReadParts(event);
        if (!matches.length)
            return next(event);
        const content = [...event.message.content];
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const approval = await approvedFor($, "read", expires);
        for (const { index, part, file } of matches) {
            const source = typeof part.content === "string" ? numberedText(part.content) : undefined;
            const prepared = covers(approval, "read") && source !== undefined
                ? await prepare($, "read", source, next.signal, approval, file, expires, part.tool_use_id)
                : { reason: "unsupported", original: true };
            if (held(prepared, covers(approval, "read") && approval.strict)) {
                content[index] = { ...part, content: WITHHELD_READ };
            }
            else if ("text" in prepared && prepared.text.replaceAll("\r\n", "\n") !== source) {
                content[index] = { ...part, content: PREPARED_SOURCE + prepared.text };
            }
        }
        for (const { key } of matches)
            pendingReads.delete(key);
        return next({ ...event, message: { ...event.message, content } });
    }).catch(async ($, event, next) => {
        if (next.called || next.origin.plugin !== "engine")
            return next(event);
        const matches = pendingReadParts(event);
        if (!matches.length)
            return next(event);
        const strict = await strictFor($, "read");
        const content = [...event.message.content];
        for (const { index, part, key } of matches) {
            if (strict)
                content[index] = { ...part, content: WITHHELD_READ };
            pendingReads.delete(key);
        }
        return next({ ...event, message: { ...event.message, content } });
    });
    on("tool.call", { tool: "Bash" }, async ($, event, next) => {
        const result = await next(event);
        if (result.deny !== undefined)
            return result;
        const expires = Date.now() + PREPARE_DEADLINE_MS;
        const approval = await approvedFor($, "output", expires);
        if (!approval)
            return result;
        const exitLine = exitCodeLine(result);
        const withheld = { deny: exitLine ? exitLine + "\n" + WITHHELD : WITHHELD };
        if (next.signal.aborted)
            return approval.strict ? withheld : result;
        if (result.isError) {
            if (!exitLine)
                return result;
            const source = result.text.slice(exitLine.length).replace(/^\r?\n/u, "");
            const body = await prepare($, "output", source, next.signal, approval, undefined, expires, event.tool_use_id ? event.tool_use_id + ":error" : undefined);
            if (held(body, approval.strict))
                return withheld;
            if (!("text" in body) || (body.original && body.text.replaceAll("\r\n", "\n") === source.replaceAll("\r\n", "\n")))
                return result;
            if (!await stillApprovedBash($, approval, next.signal))
                return body.original && !approval.strict ? result : withheld;
            const display = withBashRecovery(body, source, "error", exitLine.length + 1);
            const prepared = display.trim() ? exitLine + "\n" + display : exitLine;
            // Claude Code maps a custom typed Bash result to success even with isError.
            return prepared.length <= MAX_DENIAL_CHARS ? { deny: prepared } : body.original && !approval.strict ? result : withheld;
        }
        const bash = result.result;
        if (bash.isImage || bash.interrupted || bash.backgroundTaskId || bash.structuredContent?.length
            || bash.rawOutputPath || bash.persistedOutputPath || result.context?.length)
            return result;
        const streams = await Promise.all([
            prepare($, "output", bash.stdout, next.signal, approval, undefined, expires, event.tool_use_id ? event.tool_use_id + ":stdout" : undefined),
            prepare($, "output", bash.stderr, next.signal, approval, undefined, expires, event.tool_use_id ? event.tool_use_id + ":stderr" : undefined),
        ]);
        // A held stream holds the whole result, so a redacted stream is never restored beside it.
        if (streams.some(stream => held(stream, approval.strict)))
            return withheld;
        if (!streams.some((stream, index) => "text" in stream && stream.text !== (index ? bash.stderr : bash.stdout)))
            return result;
        if (!await stillApprovedBash($, approval, next.signal))
            return !approval.strict && streams.every(stream => stream.original) ? result : withheld;
        const [stdout, stderr] = streams.map((stream, index) => "text" in stream ? withBashRecovery(stream, index ? bash.stderr : bash.stdout, index ? "stderr" : "stdout") : index ? bash.stderr : bash.stdout);
        if (stdout === bash.stdout && stderr === bash.stderr)
            return result;
        return { result: { ...bash, stdout, stderr } };
    }).catch(async ($, event, next) => {
        if (!await strictFor($, "output"))
            return next(event);
        // A catch continuation reads the settled result without running Bash again.
        const result = next.called ? await next(event) : undefined;
        if (result?.deny !== undefined)
            return result;
        const exitLine = result ? exitCodeLine(result) : "";
        return { deny: exitLine ? exitLine + "\n" + WITHHELD : WITHHELD };
    });
}
;
