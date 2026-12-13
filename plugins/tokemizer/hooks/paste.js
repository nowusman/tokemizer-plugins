import { AgentApiError } from "./shared/api.js";
import { MAX_BYTES, PASTE_DEADLINE_MS, PREPARE_DEADLINE_MS } from "./shared/contract.js";
import { prepareItem, checkCopy } from "./setup.js";
import { pasteCopy, pastePrivacy, savedLine } from "./shared/paste-copy.js";
const PANE = "tokemizer-paste";
const MAX_PREVIEW_CHARS = 99_000;
const capability = (surface) => surface === "vscode" ? "claude-code-vscode-paste" : "claude-code-terminal-paste";
const requestId = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
let source = "";
let status = "";
let review;
let operation;
let writing = false;
let draft;
let unchanged;
let copiedPaste;
let automatic = false;
let privacyOpen = false;
let auto;
function redraw(host, message) {
    status = message;
    host.invalidate();
}
function begin(host, message) {
    const current = operation = new AbortController();
    redraw(host, message);
    return current;
}
function failureMessage(reason) {
    return reason === "signed_out" ? "Run /tokemizer login to reconnect." : reason === "quota" ? pasteCopy.quota
        : reason === "paused" ? pasteCopy.paused : reason === "timeout" ? pasteCopy.timedOut
            : reason === "redacted" ? pasteCopy.redactionBlocked : pasteCopy.failed;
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
        return error instanceof AgentApiError ? failureMessage(error.reason) : pasteCopy.expired;
    }
}
function copied(text) {
    copiedPaste = { text: text.replaceAll("\r\n", "\n"), until: Date.now() + 30_000 };
}
async function prepare(host, surface, text, maximum = false) {
    if (operation || review || !text.trim() || (unchanged?.text === text && draft?.maximum === maximum))
        return;
    unchanged = undefined;
    source = text;
    if (text.includes("\0") || new TextEncoder().encode(text).length > MAX_BYTES) {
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
        const receipt = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, input: result.input ?? 0,
            output: result.output, redactions: result.redactions,
            representation: result.original ? "original" : "redacted" };
        if ("unchanged" in result && result.unchanged)
            unchanged = receipt;
        else
            review = receipt;
        redraw(host, unchanged ? pasteCopy.unchanged : "");
        return;
    }
    redraw(host, failureMessage(result && "reason" in result ? result.reason : undefined));
}
async function copy(host, surface, prepared, text = prepared.text) {
    if (operation || (review !== prepared && unchanged !== prepared))
        return;
    const current = begin(host, pasteCopy.checking);
    const failure = await copyAccess(host, prepared, surface, current.signal);
    if (operation !== current)
        return;
    if (failure) {
        operation = review = unchanged = undefined;
        if (failure === pasteCopy.expired)
            draft = undefined;
        redraw(host, failure);
        return;
    }
    writing = true;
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
    operation = review = unchanged = undefined;
    writing = false;
    source = status = "";
    privacyOpen = false;
    draft = undefined;
}
export function setAutomatic(enabled) {
    automatic = enabled === "maximum" ? "maximum" : enabled === true;
    if (!automatic)
        auto?.abort();
}
// Replace only the native paste range. The composer still owns the draft and Send.
export async function catchPaste(host, edit, nativeSignal) {
    const raw = edit.inputText;
    if (!automatic || auto || edit.key || nativeSignal.aborted)
        return;
    if (copiedPaste && copiedPaste.until > Date.now() && raw.replaceAll("\r\n", "\n") === copiedPaste.text) {
        copiedPaste = undefined;
        return;
    }
    if (!raw.trim() || raw.includes("\0") || new TextEncoder().encode(raw).length > MAX_BYTES
        || !Number.isInteger(edit.start) || !Number.isInteger(edit.end)
        || edit.start < 0 || edit.end < edit.start || edit.end > edit.text.length)
        return;
    const current = auto = new AbortController();
    const signal = AbortSignal.any([nativeSignal, current.signal]);
    let denied = false;
    const cancelled = new Promise(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    host.invalidate();
    try {
        const result = await Promise.race([cancelled, prepareItem(host.openSession, {
                text: raw, input: "paste", signal, expires: Date.now() + PREPARE_DEADLINE_MS,
                capability: capability("terminal"), operationId: requestId(), explicit: true,
                maximum: automatic === "maximum", onDenied: () => { if (!signal.aborted)
                    denied = true; },
            }).catch(() => undefined)]);
        if (nativeSignal.aborted)
            return { text: edit.text, cursor: edit.cursor };
        if (!signal.aborted && result && "text" in result) {
            if ("unchanged" in result && result.unchanged) {
                host.toast(pasteCopy.unchanged);
                return;
            }
            const before = result.input ?? 0;
            const summary = savedLine(before, result.output ?? before - (result.saved ?? 0), result.redactions || (!result.original ? "redacted" : 0));
            host.toast(summary + (result.saved === 0 ? " · " + pasteCopy.planUsage : ""));
            return { text: edit.text.slice(0, edit.start) + result.text + edit.text.slice(edit.end), cursor: edit.start + result.text.length };
        }
        if (denied) {
            // Keep the withheld paste editable outside the composer. Never replace a review in progress.
            const opened = !signal.aborted && !source && await host.openPaste().catch(() => false);
            if (!signal.aborted) {
                if (opened && !source) {
                    source = raw;
                    redraw(host, pasteCopy.redactionBlocked);
                }
                else
                    host.toast(pasteCopy.redactionBlocked);
            }
            return { text: edit.text, cursor: edit.cursor };
        }
        if (signal.aborted)
            host.toast(pasteCopy.cancelled);
        else if (!result || !("reason" in result) || result.reason !== "no_reduction") {
            host.toast(failureMessage(result && "reason" in result ? result.reason : undefined));
        }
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
    const { Box, Button, Code, Input, Text } = host.resolve(event);
    const receipt = review;
    const current = operation;
    const rows = [];
    if (!current && !receipt) {
        rows.push(Input({
            key: "paste", label: pasteCopy.source, rows: 3, autoFocus: true, value: source,
            submitLabel: pasteCopy.optimize,
            onInput: text => {
                if (operation)
                    return;
                const changed = Boolean(source.trim()) !== Boolean(text.trim());
                source = text;
                if ((unchanged && unchanged.text !== text) || status === pasteCopy.redactionBlocked) {
                    unchanged = undefined;
                    redraw(host, "");
                }
                else if (changed)
                    host.invalidate();
            },
            onSubmit: text => { void prepare(host, event.surface, text); },
        }));
        if (source.trim() && !(unchanged && draft?.maximum)) {
            rows.push(Button({ key: "maximum", label: pasteCopy.optimizeMax, onPress: () => prepare(host, event.surface, source, true) }));
        }
        rows.push(Text({ children: [pasteCopy.cost] }));
        const changeAutomatic = async (enabled) => {
            try {
                await host.saveAutomatic(enabled);
                setAutomatic(enabled);
                host.invalidate();
            }
            catch {
                redraw(host, "Could not save this setting. Try again.");
            }
        };
        rows.push(Button({ key: "automatic", label: (automatic ? "[x] " : "[ ] ") + pasteCopy.automatic,
            onPress: () => changeAutomatic(!automatic) }));
        if (automatic)
            rows.push(Button({ key: "automatic-max", label: (automatic === "maximum" ? "[x] " : "[ ] ") + "Max on paste",
                onPress: () => changeAutomatic(automatic === "maximum" ? true : "maximum") }));
        rows.push(Button({ key: "privacy", label: pastePrivacy.title, onPress: () => { privacyOpen = !privacyOpen; host.invalidate(); } }));
        if (privacyOpen)
            rows.push(Text({ children: [pastePrivacy.rules, "\n", pastePrivacy.processing, "\n", pastePrivacy.policyUrl,
                    "\n", pastePrivacy.settings, "\n", pastePrivacy.settingsUrl] }));
        if (unchanged) {
            const original = unchanged;
            rows.push(Button({ key: "copy-original", label: pasteCopy.copyOriginal, variant: "primary",
                onPress: () => copy(host, event.surface, original) }));
        }
    }
    if (status)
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
        rows.push(Box({ flexDirection: "row", gap: 1, children: [
                Text({ children: [pasteCopy.ready] }),
                Button({ key: "edit", label: pasteCopy.edit, onPress: () => { review = undefined; redraw(host, ""); } }),
                Button({ key: "copy", label: pasteCopy.copy, variant: "primary", onPress: () => copy(host, event.surface, receipt) }),
            ] }));
        rows.push(Text({ children: [reviewSavings(receipt)] }));
        if (receipt.saved === 0)
            rows.push(Text({ children: [pasteCopy.planUsage] }));
        if (receipt.representation === "original" && draft) {
            const original = draft.text;
            rows.push(Button({ key: "original", label: pasteCopy.copyOriginal, onPress: () => copy(host, event.surface, receipt, original) }));
        }
    }
    if (receipt) {
        // One drawing holds 100,000 characters; the pane scrolls, and Copy always has the whole text.
        const visible = receipt.text.slice(0, MAX_PREVIEW_CHARS);
        rows.push(Code({ source: visible }));
        if (visible.length < receipt.text.length)
            rows.push(Text({ children: ["Copy has the full text."] }));
    }
    return Box({ flexDirection: "column", children: rows });
}
