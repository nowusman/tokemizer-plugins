import { prepareItem, checkCopy } from "./setup.js";
const PANE = "tokemizer-paste";
const MAX_BYTES = 200_000;
const MAX_PREVIEW_CHARS = 99_000;
const PASTE_DEADLINE_MS = 8_000;
let source = "";
let status = "";
let review;
let page = 0;
let operation;
let writing = false;
let draft;
let heldComposer = "";
function redraw(host, message) {
    status = message;
    host.invalidate();
}
function begin(host, surface, message) {
    const current = operation = { controller: new AbortController(), surface };
    redraw(host, message);
    return current;
}
async function prepare(host, surface, text) {
    if (operation || review || !text.trim())
        return;
    source = text;
    if (text.includes("\0") || new TextEncoder().encode(text).length > MAX_BYTES) {
        redraw(host, "Paste a smaller text excerpt.");
        return;
    }
    const current = begin(host, surface, "Preparing paste…");
    if (draft?.text !== text || draft.surface !== surface) {
        const id = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, "0")).join("");
        draft = { text, surface, id, retry: {} };
    }
    const action = draft;
    const denyOriginal = () => {
        if (surface === "vscode" && operation === current)
            heldComposer = action.text;
    };
    const capability = surface === "vscode" ? "claude-code-vscode-paste" : "claude-code-terminal-paste";
    const result = await prepareItem(host.openSession, { text, input: "paste", signal: current.controller.signal, expires: Date.now() + PASTE_DEADLINE_MS, capability, operationId: action.id, explicit: true, retry: action.retry, onDenied: denyOriginal }).catch(() => undefined);
    if (operation !== current)
        return;
    operation = undefined;
    if (result && "text" in result && result.key && result.copy) {
        page = 0;
        review = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, representation: result.original ? "original" : "redacted" };
        redraw(host, "");
        return;
    }
    redraw(host, "Could not prepare this paste. Try again.");
}
async function copy(host, surface, prepared) {
    if (operation || review !== prepared)
        return;
    const current = begin(host, surface, "Checking access…");
    const checked = await checkCopy(host.openSession, prepared.key, prepared.copy, surface === "vscode" ? "claude-code-vscode-paste" : "claude-code-terminal-paste", current.controller.signal).catch(() => false);
    if (operation !== current)
        return;
    if (!checked) {
        operation = review = undefined;
        redraw(host, "Access changed. Prepare the paste again.");
        return;
    }
    writing = true;
    redraw(host, "Copying…");
    const copied = await host.copy({ text: prepared.text, surface }).catch(() => undefined);
    if (operation !== current)
        return;
    writing = false;
    operation = undefined;
    if (!copied?.isCopied) {
        redraw(host, "Could not copy. Try again.");
        return;
    }
    resetPaste();
    try {
        await host.close({ id: PANE });
        host.toast(surface === "vscode" ? "Copied. Replace the original text in your draft." : "Copied. Paste into your draft.");
    }
    catch {
        redraw(host, "Copied. Paste into your draft.");
    }
}
export function resetPaste() {
    operation?.controller.abort();
    operation = review = undefined;
    writing = false;
    source = status = "";
    draft = undefined;
}
export function activePasteSurface() {
    return operation?.surface;
}
export function holdsPasteOriginal(submitted) {
    if (!heldComposer)
        return false;
    if (restoreVSCodeDraft(submitted, heldComposer).replaceAll("\r\n", "\n").includes(heldComposer.replaceAll("\r\n", "\n")))
        return true;
    heldComposer = "";
    return false;
}
export function restoreVSCodeDraft(submitted, captured = source) {
    // The VS Code composer adds delimiters around pasted blocks when it submits them.
    return submitted.replace(/(?:\n\n)?(<pasted_content id="([a-f0-9]{4})">\n([\s\S]*?)\n<\/pasted_content id="\2">)(?:\n\n)?/gu, (serialized, wrapped, _id, body) => body && captured.includes(body) && !captured.includes(wrapped) ? body : serialized);
}
export function renderPaste(host, event) {
    const { Box, Button, Code, Input, Text } = host.resolve(event);
    const receipt = review;
    const current = operation;
    const rows = [];
    const fromDraft = event.surface === "vscode";
    if (!current && !receipt && fromDraft) {
        rows.push(Text({ children: ["Paste the source into Claude’s draft."] }));
        rows.push(Button({
            key: "prepare", label: "Prepare draft", variant: "primary", onPress: async () => {
                const { text } = await host.readDraft();
                if (text.trim())
                    void prepare(host, event.surface, text);
                else if (!operation && !review)
                    redraw(host, "Paste text to prepare.");
            },
        }));
    }
    else if (!current && !receipt) {
        rows.push(Input({
            key: "paste", label: "Paste a log or diff", rows: 3, autoFocus: true, value: source,
            submitLabel: "Prepare",
            onInput: text => { if (!operation)
                source = text; },
            onSubmit: text => { void prepare(host, event.surface, text); },
        }));
    }
    if (status)
        rows.push(Text({ children: [status] }));
    if (receipt) {
        rows.push(Text({ children: [receipt.saved.toLocaleString() + " tokens saved" + (receipt.representation === "redacted" ? " (redacted)" : "")] }));
    }
    if (current && !writing) {
        rows.push(Button({
            label: "Cancel", onPress: () => {
                if (operation !== current || writing)
                    return;
                current.controller.abort();
                operation = undefined;
                redraw(host, "Cancelled.");
            },
        }));
    }
    else if (!operation && receipt) {
        rows.push(Button({ key: "copy", label: "Copy", variant: "primary", onPress: () => copy(host, event.surface, receipt) }));
    }
    if (receipt) {
        const pages = Math.ceil(receipt.text.length / MAX_PREVIEW_CHARS);
        if (pages > 1) {
            rows.push(Text({ children: [`Page ${page + 1} of ${pages}`] }));
            if (page > 0)
                rows.push(Button({ label: "Previous page", onPress: () => { page--; host.invalidate(); } }));
            if (page + 1 < pages)
                rows.push(Button({ label: "Next page", onPress: () => { page++; host.invalidate(); } }));
        }
        const visible = receipt.text.slice(page * MAX_PREVIEW_CHARS, (page + 1) * MAX_PREVIEW_CHARS);
        rows.push(fromDraft ? Code({ source: visible }) : Text({ children: [visible], mono: true }));
    }
    return Box({ flexDirection: "column", children: rows });
}
