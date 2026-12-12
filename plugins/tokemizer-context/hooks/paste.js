import { AgentApiError } from "./shared/api.js";
import { prepareItem, checkCopy } from "./setup.js";
import { pasteCopy, savedLine } from "./shared/paste-copy.js";
const PANE = "tokemizer-paste";
const MAX_BYTES = 200_000;
const MAX_PREVIEW_CHARS = 99_000;
const PASTE_DEADLINE_MS = 8_000;
const MIN_AUTOMATIC_CHARS = 2_000;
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
            : reason === "redacted" ? pasteCopy.redacted : pasteCopy.failed;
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
async function prepare(host, surface, text) {
    if (operation || review || !text.trim() || unchanged?.text === text)
        return;
    unchanged = undefined;
    source = text;
    if (text.includes("\0") || new TextEncoder().encode(text).length > MAX_BYTES) {
        redraw(host, pasteCopy.tooLarge);
        return;
    }
    const current = begin(host, pasteCopy.optimizing);
    if (draft?.text !== text || draft.surface !== surface) {
        draft = { text, surface, id: requestId(), retry: {} };
    }
    const action = draft;
    const result = await prepareItem(host.openSession, { text, input: "paste", signal: current.signal,
        expires: Date.now() + PASTE_DEADLINE_MS, capability: capability(surface), operationId: action.id,
        explicit: true, retry: action.retry }).catch(() => undefined);
    if (operation !== current)
        return;
    operation = undefined;
    if (result && "text" in result && result.key && result.copy) {
        const receipt = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, input: result.input ?? 0,
            output: result.output, redactions: result.redactions,
            representation: result.original ? "original" : "redacted" };
        if ("unchanged" in result && result.unchanged)
            unchanged = receipt;
        else
            review = receipt;
        redraw(host, unchanged ? pasteCopy.noSaving : "");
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
    draft = undefined;
}
export function setAutomatic(enabled) {
    automatic = enabled === true;
    if (!automatic && auto && auto.copying !== "writing") {
        auto.controller.abort();
        auto = undefined;
    }
}
// Capture only an opted-in paste. A reviewed copy can be pasted once without reprocessing.
export function catchPaste(host, edit) {
    const raw = edit.inputText;
    if (edit.key)
        return undefined;
    if (copiedPaste && copiedPaste.until > Date.now() && raw.replaceAll("\r\n", "\n") === copiedPaste.text) {
        copiedPaste = undefined;
        return undefined;
    }
    if (!automatic || auto || raw.length < MIN_AUTOMATIC_CHARS || !raw.trim()
        || raw.includes("\0") || new TextEncoder().encode(raw).length > MAX_BYTES)
        return undefined;
    auto = { raw, id: requestId(), retry: {}, controller: new AbortController(),
        state: "working", message: pasteCopy.optimizing };
    void optimizePaste(host, auto);
    return { text: edit.text, cursor: edit.cursor };
}
async function optimizePaste(host, current) {
    host.invalidate();
    const { signal } = current.controller;
    const result = await prepareItem(host.openSession, { text: current.raw, input: "paste", signal, expires: Date.now() + PASTE_DEADLINE_MS,
        capability: capability("terminal"), operationId: current.id, explicit: true, retry: current.retry })
        .catch(() => undefined);
    if (auto !== current || signal.aborted)
        return;
    if (!result || !("text" in result) || !result.key || !result.copy) {
        const reason = result && "reason" in result ? result.reason : undefined;
        finishPaste(host, current, "failed", failureMessage(reason));
        return;
    }
    current.review = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, input: result.input ?? 0,
        output: result.output, redactions: result.redactions,
        representation: result.original ? "original" : "redacted" };
    const noSaving = "unchanged" in result && result.unchanged;
    finishPaste(host, current, noSaving ? "unchanged" : "ready", noSaving ? pasteCopy.noSaving : pasteCopy.optimized);
}
function finishPaste(host, current, state, message) {
    current.state = state;
    current.message = message;
    host.invalidate();
}
export function pendingPasteMessage() {
    if (!auto)
        return;
    return auto.state === "working" ? pasteCopy.pending : pasteCopy.reviewBeforeSend;
}
async function copyAuto(host, current, surface, text) {
    const receipt = current.review;
    if (auto !== current || current.copying || !receipt)
        return;
    const { signal } = current.controller;
    current.copying = "checking";
    host.invalidate();
    const failure = await copyAccess(host, receipt, "terminal", signal);
    if (auto !== current || signal.aborted)
        return;
    if (failure) {
        current.review = current.copying = undefined;
        finishPaste(host, current, "failed", failure);
        return;
    }
    current.copying = "writing";
    host.invalidate();
    const result = await host.copy({ text, surface }).catch(() => undefined);
    if (auto !== current || signal.aborted)
        return;
    if (!result?.isCopied) {
        current.copying = undefined;
        finishPaste(host, current, current.state, "Could not copy. Try again.");
        return;
    }
    copied(text);
    auto = undefined;
    host.invalidate();
    host.toast(pasteCopy.copied);
}
export function renderAutoPaste(host, event) {
    const current = auto;
    if (!current)
        return undefined;
    const { Box, Button, Text } = host.resolve(event);
    const line = current.copying ? (current.copying === "checking" ? pasteCopy.checking : pasteCopy.copying)
        : current.review && current.state === "ready"
            ? current.message + " · " + reviewSavings(current.review)
            : current.message;
    const buttons = [];
    if (!current.copying && current.state !== "working") {
        if (current.state === "failed" && [pasteCopy.failed, pasteCopy.expired, pasteCopy.timedOut].some(message => message === current.message)) {
            buttons.push(Button({ key: "retry", label: pasteCopy.retry, variant: "primary", onPress: () => {
                    if (auto !== current)
                        return;
                    current.controller.abort();
                    const retry = auto = { ...current, controller: new AbortController(), state: "working", message: pasteCopy.optimizing };
                    if (current.message === pasteCopy.expired) {
                        retry.id = requestId();
                        retry.retry = {};
                    }
                    void optimizePaste(host, retry);
                } }));
        }
        const receipt = current.review;
        if (receipt && current.state === "ready")
            buttons.push(Button({ key: "copy", label: pasteCopy.copy, variant: "primary",
                onPress: () => copyAuto(host, current, event.surface, receipt.text) }));
        if (receipt?.representation === "original")
            buttons.push(Button({ key: "original", label: pasteCopy.copyOriginal,
                variant: current.state === "unchanged" ? "primary" : undefined, onPress: () => copyAuto(host, current, event.surface, current.raw) }));
    }
    if (current.copying !== "writing")
        buttons.push(Button({ key: "cancel", label: pasteCopy.cancel, onPress: () => {
                if (auto !== current || current.copying === "writing")
                    return;
                current.controller.abort();
                auto = undefined;
                host.invalidate();
                host.toast(pasteCopy.cancelled);
            } }));
    return Box({ flexDirection: "row", gap: 1, children: [Text({ children: [pasteCopy.title + " · " + line] }), ...buttons] });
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
                source = text;
                if (unchanged && unchanged.text !== text) {
                    unchanged = undefined;
                    redraw(host, "");
                }
            },
            onSubmit: text => { void prepare(host, event.surface, text); },
        }));
    }
    if (!current && !receipt) {
        rows.push(Text({ children: [pasteCopy.cost] }));
        rows.push(Button({ key: "automatic", label: (automatic ? "[x] " : "[ ] ") + pasteCopy.automatic, onPress: async () => {
                const enabled = !automatic;
                try {
                    await host.saveAutomatic(enabled);
                    setAutomatic(enabled);
                    host.invalidate();
                }
                catch {
                    redraw(host, "Could not save this setting. Try again.");
                }
            } }));
        if (unchanged) {
            const original = unchanged;
            rows.push(Button({ key: "copy-original", label: pasteCopy.copyOriginal, variant: "primary",
                onPress: () => copy(host, event.surface, original) }));
        }
    }
    if (status)
        rows.push(Text({ children: [status] }));
    if (receipt)
        rows.push(Text({ children: [reviewSavings(receipt)] }));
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
        rows.push(Button({ key: "copy", label: pasteCopy.copy, variant: "primary", onPress: () => copy(host, event.surface, receipt) }));
        if (receipt.representation === "original" && draft) {
            const original = draft.text;
            rows.push(Button({ key: "original", label: pasteCopy.copyOriginal, onPress: () => copy(host, event.surface, receipt, original) }));
        }
        rows.push(Button({ key: "edit", label: pasteCopy.edit, onPress: () => { review = undefined; redraw(host, ""); } }));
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
