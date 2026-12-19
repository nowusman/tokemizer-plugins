import { AgentApiError } from "./shared/api.js";
import { ClientVersionError } from "./shared/auth.js";
import { contract, PASTE_DEADLINE_MS, PREPARE_DEADLINE_MS } from "./shared/contract.js";
import { hookInstaller } from "./shared/agent-packages.js";
import { fitsPaste } from "./shared/agent-file.js";
import { warmPasteTokenizer } from "./shared/reduce.js";
import { prepareItem, checkCopy } from "./setup.js";
import { automationCopy, pasteCopy, pastePrivacy, savedLine } from "./shared/paste-copy.js";
const PANE = "tokemizer-paste";
const MAX_PREVIEW_CHARS = 99_000;
const capability = (surface) => surface === "vscode" ? "claude-code-vscode-paste" : "claude-code-terminal-paste";
const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
let source = "";
let status = "";
let needsSignIn = false;
let review;
let operation;
let writing = false;
let draft;
let maximum = false;
let copiedPaste;
let automatic = false;
let addToDraft = true;
let privacyOpen = false;
let accountOpen = false;
let signInLink = "";
let automationHelp = "";
let auto;
function redraw(host, message) {
    if (!operation)
        signInLink = "";
    if (message === pasteCopy.signIn)
        needsSignIn = true;
    status = message;
    host.invalidate();
}
function begin(host, message) {
    accountOpen = false;
    const current = operation = new AbortController();
    redraw(host, message);
    return current;
}
function failureMessage(reason) {
    return reason === "signed_out" || reason === "offline" ? pasteCopy.signIn : reason === "quota" ? pasteCopy.quota
        : reason === "paused" ? pasteCopy.paused : reason === "timeout" ? pasteCopy.timedOut
            : reason === "redacted" ? pasteCopy.redactionBlocked : pasteCopy.failed;
}
export async function openPastePane(host) {
    if (operation || review)
        return host.openPaste();
    needsSignIn = true;
    const current = begin(host, "Connecting to Tokemizer…");
    const opened = await host.openPaste().catch(() => false);
    if (operation !== current)
        return opened;
    if (!opened) {
        operation = undefined;
        return false;
    }
    void checkConnection(host, current, false);
    return true;
}
async function checkConnection(host, current, signIn) {
    let connected = false, message = "";
    try {
        const session = await host.openSession();
        if (signIn) {
            await session.signIn(current.signal, (code, link) => {
                if (operation !== current)
                    return;
                signInLink = link;
                redraw(host, code);
            });
            if (operation !== current)
                return;
            draft = undefined;
            message = "Connected to Tokemizer.";
        }
        await session.access(Date.now() + PREPARE_DEADLINE_MS, undefined, true, current.signal);
        connected = true;
    }
    catch (error) {
        connected = error instanceof AgentApiError && error.reason === "quota";
        message = error instanceof ClientVersionError ? error.message : connected ? pasteCopy.quota
            : signIn ? "Could not connect. Try again or run /tokemizer login." : pasteCopy.signIn;
    }
    if (operation !== current)
        return;
    operation = undefined;
    needsSignIn = !connected;
    redraw(host, message);
}
function reviewSavings(receipt) {
    return savedLine(receipt.input, receipt.output ?? receipt.input - receipt.saved, receipt.redactions || (receipt.representation === "redacted" ? "redacted" : 0));
}
async function copyAccess(host, receipt, surface, signal) {
    try {
        if (!await checkCopy(host.openSession, receipt.key, receipt.copy, capability(surface), signal))
            return pasteCopy.expired;
    }
    catch (error) {
        if (error instanceof AgentApiError) {
            if (error.denied)
                return pasteCopy.expired;
            if (["signed_out", "quota", "paused"].includes(error.reason))
                return failureMessage(error.reason);
        }
        return "Could not check access. Try again.";
    }
}
function copied(text) {
    copiedPaste = { text: text.replaceAll("\r\n", "\n"), until: Date.now() + 30_000 };
}
async function prepare(host, surface, text, insert = addToDraft) {
    if (operation || review || !text.trim())
        return;
    source = text;
    if (needsSignIn)
        return redraw(host, pasteCopy.signIn);
    if (text.includes("\0") || !fitsPaste(text)) {
        redraw(host, pasteCopy.tooLarge);
        return;
    }
    const current = begin(host, pasteCopy.optimizing);
    if (draft?.text !== text || draft.surface !== surface || draft.maximum !== maximum) {
        draft = { text, surface, id: requestId(), maximum, retry: {} };
    }
    const action = draft;
    const result = await prepareItem(host.openSession, { text, input: "paste", signal: current.signal,
        expires: Date.now() + PASTE_DEADLINE_MS, capability: capability(surface), operationId: action.id,
        explicit: true, maximum, retry: action.retry }).catch(() => undefined);
    if (operation !== current)
        return;
    operation = undefined;
    if (action.retry.invalid)
        draft = undefined;
    if (result && "text" in result && result.key && result.copy) {
        needsSignIn = false;
        review = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, input: result.input ?? 0,
            unchanged: "unchanged" in result && result.unchanged === true,
            output: result.output, redactions: result.redactions,
            representation: result.original ? "original" : "redacted" };
        if (insert)
            return deliver(host, surface, review, "draft", true);
        redraw(host, "");
        return;
    }
    redraw(host, failureMessage(result && "reason" in result ? result.reason : undefined));
}
async function deliver(host, surface, prepared, destination, immediate = false) {
    const toDraft = destination === "draft";
    if (operation || review !== prepared || (toDraft && prepared.draftState))
        return;
    const text = destination === "original" ? draft?.text : prepared.text;
    if (!text)
        return;
    const current = begin(host, pasteCopy.checking);
    const failure = immediate ? undefined : await copyAccess(host, prepared, surface, current.signal);
    if (operation !== current)
        return;
    if (failure) {
        operation = undefined;
        if (failure === pasteCopy.expired || failure === pasteCopy.signIn) {
            review = draft = undefined;
            if (prepared.representation === "redacted")
                source = prepared.text;
        }
        redraw(host, failure);
        return;
    }
    writing = true;
    if (toDraft) {
        redraw(host, pasteCopy.adding);
        const added = await host.appendDraft(text).catch(() => undefined);
        if (operation !== current)
            return;
        writing = false;
        operation = undefined;
        prepared.draftState = added ? "added" : added === false ? "unavailable" : "unconfirmed";
        redraw(host, added ? "" : added === false ? pasteCopy.draftUnavailable : pasteCopy.checkDraft);
        return;
    }
    redraw(host, pasteCopy.copying);
    const result = await host.copy({ text, surface }).catch(() => undefined);
    if (operation !== current)
        return;
    writing = false;
    operation = undefined;
    if (!result?.isCopied) {
        redraw(host, "Could not copy. Try again.");
        return;
    }
    copied(text);
    resetPaste();
    try {
        await host.close({ id: PANE });
        host.toast(pasteCopy.copied);
    }
    catch {
        redraw(host, pasteCopy.copied);
    }
}
export function resetPaste() {
    operation?.abort();
    operation = review = undefined;
    maximum = automatic === "maximum";
    writing = false;
    source = status = "";
    signInLink = "";
    privacyOpen = false;
    accountOpen = false;
    automationHelp = "";
    draft = undefined;
}
export function setAutomatic(enabled) {
    automatic = enabled === "maximum" ? "maximum" : enabled === true;
    maximum = automatic === "maximum";
    // Keep tokenizer initialization outside Claude's 50 ms prompt.edit budget.
    if (automatic === true)
        void warmPasteTokenizer().catch(() => { });
    if (!automatic)
        auto?.abort();
}
export function setAddToDraft(enabled) {
    addToDraft = enabled !== false;
    if (!addToDraft)
        auto?.abort();
}
// Append approved text without replacing the current selection or submitting the draft.
export async function catchPaste(host, edit, nativeSignal) {
    const raw = edit.inputText;
    if (!automatic || auto || edit.key || nativeSignal.aborted)
        return;
    if (copiedPaste && copiedPaste.until > Date.now() && raw.replaceAll("\r\n", "\n") === copiedPaste.text) {
        copiedPaste = undefined;
        return;
    }
    if (!raw.trim() || raw.includes("\0") || !fitsPaste(raw)
        || !Number.isInteger(edit.start) || !Number.isInteger(edit.end)
        || edit.start < 0 || edit.end < edit.start || edit.end > edit.text.length)
        return;
    if (!addToDraft) {
        if (!operation && review?.draftState === "added")
            resetPaste();
        const opened = !source && !operation && !review && await host.openPaste().catch(() => false);
        if (opened && !nativeSignal.aborted && !source)
            void prepare(host, "terminal", raw, false);
        else if (!nativeSignal.aborted)
            host.toast(source || operation
                ? "Finish the current paste before pasting again." : "Open /tokemizer paste and paste there to review.");
        return { text: edit.text, cursor: edit.cursor };
    }
    const current = auto = new AbortController();
    const signal = AbortSignal.any([nativeSignal, current.signal]);
    let denied = false;
    const cancelled = new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    host.invalidate();
    try {
        const result = await Promise.race([cancelled, prepareItem(host.openSession, {
                text: raw, input: "paste", signal, expires: Date.now() + PASTE_DEADLINE_MS,
                capability: capability("terminal"), operationId: requestId(), explicit: true,
                maximum: automatic === "maximum", onDenied: () => { if (!signal.aborted)
                    denied = true; },
            }).catch(() => undefined)]);
        if (signal.aborted) {
            if (!nativeSignal.aborted)
                host.toast(pasteCopy.cancelled);
            // Falling through to the host's default paste would insert the raw clipboard.
            return { text: edit.text, cursor: edit.cursor };
        }
        if (result && "text" in result) {
            if ("unchanged" in result && result.unchanged) {
                host.toast(pasteCopy.unchanged);
            }
            else {
                const before = result.input ?? 0;
                const summary = savedLine(before, result.output ?? before - (result.saved ?? 0), result.redactions || (!result.original ? "redacted" : 0));
                host.toast(summary + (result.saved === 0 ? " · " + pasteCopy.planUsage : ""));
            }
            const separator = /\S$/.test(edit.text) && /^\S/.test(result.text) ? "\n" : "";
            const text = edit.text + separator + result.text;
            return { text, cursor: text.length };
        }
        const reason = result && "reason" in result ? result.reason : undefined;
        if (denied) {
            // Keep the withheld paste editable outside the composer. Never replace a review in progress.
            const opened = !signal.aborted && !source && await host.openPaste().catch(() => false);
            if (!signal.aborted) {
                const message = failureMessage(reason);
                if (opened && !source) {
                    source = raw;
                    redraw(host, message);
                }
                else
                    host.toast(message);
            }
            return { text: edit.text, cursor: edit.cursor };
        }
        if (!result || !("reason" in result) || result.reason !== "no_reduction") {
            host.toast(reason === "signed_out" ? "Run /tokemizer login to reconnect." : failureMessage(reason));
        }
        return { text: edit.text, cursor: edit.cursor };
    }
    finally {
        auto = undefined;
        current.abort();
        host.invalidate();
    }
}
export function pendingPasteMessage() {
    return auto ? pasteCopy.pending : undefined;
}
export function renderAutoPaste(host, event) {
    const current = auto;
    if (!current || current.signal.aborted)
        return;
    const { Box, Button, Text } = host.resolve(event);
    return Box({ flexDirection: "row", gap: 1, children: [
            Text({ children: [pasteCopy.title + " · " + pasteCopy.optimizing] }),
            Button({ key: "cancel", label: pasteCopy.cancel, onPress: () => current.abort() }),
        ] });
}
export function renderPaste(host, event) {
    const { Box, Button, Code, Input, Link, Text } = host.resolve(event);
    const receipt = review;
    const current = operation;
    const rows = [];
    const startDraft = (text = "") => {
        source = text;
        review = draft = undefined;
        redraw(host, "");
    };
    const changeMode = async (enabled, max) => {
        try {
            if (enabled || automatic) {
                const choice = enabled && max ? "maximum" : enabled;
                await host.saveAutomatic(choice);
                setAutomatic(choice);
            }
            maximum = max;
            host.invalidate();
        }
        catch {
            redraw(host, "Could not save this setting. Try again.");
        }
    };
    const changeAccount = async (logout) => {
        if (operation)
            return;
        auto?.abort();
        needsSignIn = true;
        automationHelp = "";
        if (review?.representation === "redacted")
            source = review.text;
        review = draft = undefined;
        if (!logout)
            return void checkConnection(host, begin(host, "Connecting to Tokemizer…"), true);
        writing = true;
        const pending = begin(host, "Signing out…");
        const message = await host.signOut().then(() => "Signed out of Tokemizer.", () => "Sign-out unconfirmed. Check your account.");
        if (operation !== pending)
            return;
        writing = false;
        operation = undefined;
        redraw(host, message);
    };
    if (!current && needsSignIn) {
        rows.push(Button({ key: "connect", label: "🔴 Sign in", onPress: () => changeAccount(false) }));
    }
    else if (!current) {
        rows.push(Box({ flexDirection: "row", gap: 1, children: [
                Button({ key: "account", label: "🟢 Account ▾", onPress: () => {
                        accountOpen = !accountOpen;
                        host.invalidate();
                    } }),
                ...(!receipt ? [Button({ key: "maximum", label: maximum ? "Max" : "Standard",
                        onPress: () => changeMode(Boolean(automatic), !maximum) }),
                    Button({ key: "clear", label: pasteCopy.clear, onPress: () => startDraft() })] : []),
            ] }));
        if (accountOpen)
            rows.push(Box({ flexDirection: "row", gap: 1, children: [
                    Text({ children: [Link({ href: "https://www.tokemizer.com/dashboard/integration", label: "Manage account" })] }),
                    Button({ key: "reconnect", label: "Reconnect", onPress: () => changeAccount(false) }),
                    Button({ key: "sign-out", label: "Sign out", onPress: () => changeAccount(true) }),
                    Text({ children: [Link({ href: "https://www.tokemizer.com", label: "Tokemizer" })] }),
                    Text({ children: [Link({ href: "https://www.tokemizer.com/plans", label: "Plans and pricing" })] }),
                ] }));
    }
    if (!current && !receipt && !needsSignIn) {
        rows.push(Input({
            key: "paste", label: pasteCopy.source, rows: 3, autoFocus: true, value: source,
            submitLabel: pasteCopy.optimize,
            onInput: text => {
                if (operation)
                    return;
                source = text;
                if (status)
                    redraw(host, "");
            },
            onSubmit: text => { void prepare(host, event.surface, text); },
        }));
    }
    if (signInLink)
        rows.push(Text({ children: [Link({ href: signInLink, label: "Continue in browser" }), " · ", status] }));
    else if (status)
        rows.push(Text({ children: [status] }));
    if (current && !writing) {
        rows.push(Button({
            key: "cancel", label: pasteCopy.cancel, onPress: () => {
                if (operation !== current || writing)
                    return;
                current.abort();
                operation = undefined;
                redraw(host, pasteCopy.cancelled);
            },
        }));
    }
    else if (!operation && receipt) {
        const added = receipt.draftState === "added";
        const canAdd = !receipt.draftState;
        const title = added ? receipt.unchanged ? pasteCopy.originalTitle : !receipt.saved ? pasteCopy.redactedTitle : pasteCopy.addedTitle
            : canAdd ? pasteCopy.readyToAdd : pasteCopy.ready;
        rows.push(Box({ flexDirection: "row", gap: 1, children: [
                Text({ children: [added ? title + " · " + pasteCopy.notSent : title] }),
                Button({ key: "new", label: pasteCopy.newPaste, onPress: () => startDraft() }),
                added ? Button({ key: "preview", label: receipt.expanded ? "Hide preview" : "Preview",
                    onPress: () => { receipt.expanded = !receipt.expanded; host.invalidate(); } })
                    : Button({ key: "edit", label: receipt.unchanged ? pasteCopy.edit : pasteCopy.editResult, onPress: () => startDraft(receipt.text) }),
                Button({ key: "copy", label: pasteCopy.copy, onPress: () => deliver(host, event.surface, receipt, "copy") }),
                ...(canAdd ? [Button({ key: "add", label: receipt.unchanged ? pasteCopy.addOriginal : pasteCopy.addToDraft,
                        variant: "primary", onPress: () => deliver(host, event.surface, receipt, "draft") })] : []),
            ] }));
        rows.push(Text({ children: [receipt.unchanged ? pasteCopy.unchanged : reviewSavings(receipt)] }));
        if (!receipt.unchanged && receipt.saved === 0)
            rows.push(Text({ children: [pasteCopy.planUsage] }));
    }
    if (receipt && (receipt.draftState !== "added" || receipt.expanded)) {
        // One drawing holds 100,000 characters; the pane scrolls, and Copy always has the whole text.
        const visible = receipt.text.slice(0, MAX_PREVIEW_CHARS);
        rows.push(Code({ source: visible }));
        if (visible.length < receipt.text.length)
            rows.push(Text({ children: ["Copy has the full text."] }));
    }
    if (!current) {
        const actions = [];
        if (!receipt && (!needsSignIn || automatic)) {
            actions.push(Button({ key: "automatic", label: (automatic ? "[x] " : "[ ] ") + pasteCopy.automatic,
                onPress: () => changeMode(!automatic, maximum) }));
        }
        if (!receipt && !needsSignIn) {
            actions.push(Button({ key: "auto-draft", label: (addToDraft ? "[x] " : "[ ] ") + pasteCopy.addToDraft,
                onPress: async () => {
                    const enabled = !addToDraft;
                    try {
                        await host.saveAddToDraft(enabled);
                        setAddToDraft(enabled);
                        host.invalidate();
                    }
                    catch {
                        redraw(host, "Could not save this setting. Try again.");
                    }
                } }));
        }
        else if (receipt && receipt.draftState !== "added" && !receipt.unchanged && receipt.representation === "original" && draft) {
            actions.push(Button({ key: "edit-input", label: pasteCopy.edit, onPress: () => { review = undefined; redraw(host, ""); } }));
            actions.push(Button({ key: "original", label: pasteCopy.copyOriginal, onPress: () => deliver(host, event.surface, receipt, "original") }));
        }
        const help = [];
        if (!receipt) {
            help.push(Button({ key: "workspace", label: automationCopy.title + (automationHelp ? " ▴" : " ▾"), onPress: async () => {
                    if (automationHelp)
                        automationHelp = "";
                    else if (needsSignIn)
                        automationHelp = pasteCopy.signIn;
                    else {
                        const state = await host.openSession().then(s => s.status()).catch(() => null);
                        if (!state?.signed_in)
                            return redraw(host, pasteCopy.signIn);
                        automationHelp = state.workspace === "on" ? "Workspace approved. Run /tokemizer off to pause." :
                            (state.workspace === "paused" ? "Workspace paused. " : "") + "Run /tokemizer on and confirm your project.";
                    }
                    host.invalidate();
                } }));
        }
        help.push(Button({ key: "privacy", label: pastePrivacy.title + (privacyOpen ? " ▴" : " ▾"), onPress: () => { privacyOpen = !privacyOpen; host.invalidate(); } }));
        const separated = (controls) => Box({
            flexDirection: "row", gap: 1,
            children: controls.flatMap((control, index) => index ? [Text({ children: ["|"] }), control] : [control]),
        });
        const columns = event.component === "Pane" ? event.props?.bodyColumns ?? 80 : 80;
        if (columns >= 96)
            rows.push(separated([...actions, ...help]));
        else if (columns < 48)
            rows.push(Box({ flexDirection: "column", children: [...actions, ...help] }));
        else {
            if (actions.length)
                rows.push(separated(actions));
            rows.push(separated(help));
        }
        if (!receipt && automationHelp) {
            const installer = hookInstaller(contract.version, "claude-code");
            rows.push(Text({ children: [
                    "Optional hooks shorten eligible Bash output and file reads. ", automationCopy.independence,
                    "\n", installer.npm, "\n",
                    Link({ href: installer.download, label: "Download add-on" }), "  ",
                    Link({ href: "https://www.tokemizer.com/install?app=claude-code#automatic-optimization", label: "Setup guide" }),
                    "\n", automationHelp,
                ] }));
            rows.push(Button({ key: "copy-npm", label: "Copy npm command", onPress: async () => {
                    const copied = await host.copy({ text: installer.npm, surface: event.surface }).catch(() => undefined);
                    redraw(host, copied?.isCopied ? "Copied npm command." : "Select and copy the command above.");
                } }));
        }
        if (!receipt)
            rows.push(Text({ children: [pasteCopy.cost] }));
        if (privacyOpen)
            rows.push(Text({ children: [pastePrivacy.reduction, "\n\n", pastePrivacy.settings, "\n", pastePrivacy.settingsLabel, " ", pastePrivacy.settingsUrl] }));
    }
    return Box({ flexDirection: "column", children: rows });
}
