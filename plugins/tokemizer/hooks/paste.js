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
function redraw($, message) {
    status = message;
    $.ui.invalidate("ui.render");
}
function begin($, surface, message) {
    const current = operation = { controller: new AbortController(), surface };
    redraw($, message);
    return current;
}
async function prepare($, surface, text) {
    if (operation || review || !text.trim())
        return;
    source = text;
    if (text.includes("\0") || new TextEncoder().encode(text).length > MAX_BYTES) {
        redraw($, "Paste a smaller text excerpt.");
        return;
    }
    const current = begin($, surface, "Preparing paste…");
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
    const result = await prepareItem($, { text, input: "paste", signal: current.controller.signal, expires: Date.now() + PASTE_DEADLINE_MS, capability, operationId: action.id, explicit: true, retry: action.retry, onDenied: denyOriginal }).catch(() => undefined);
    if (operation !== current)
        return;
    operation = undefined;
    if (result && "text" in result && result.key && result.copy) {
        page = 0;
        review = { text: result.text, key: result.key, copy: result.copy, saved: result.saved ?? 0, representation: result.original ? "original" : "redacted" };
        redraw($, "");
        return;
    }
    redraw($, "Could not prepare this paste. Try again.");
}
async function copy($, surface, prepared) {
    if (operation || review !== prepared)
        return;
    const current = begin($, surface, "Checking access…");
    const checked = await checkCopy($, prepared.key, prepared.copy, surface === "vscode" ? "claude-code-vscode-paste" : "claude-code-terminal-paste", current.controller.signal).catch(() => false);
    if (operation !== current)
        return;
    if (!checked) {
        operation = review = undefined;
        redraw($, "Access changed. Prepare the paste again.");
        return;
    }
    writing = true;
    redraw($, "Copying…");
    const copied = await $.ui.copy({ text: prepared.text, surface }).catch(() => undefined);
    if (operation !== current)
        return;
    writing = false;
    operation = undefined;
    if (!copied?.isCopied) {
        redraw($, "Could not copy. Try again.");
        return;
    }
    resetPaste();
    try {
        await $.ui.close({ id: PANE });
        $.ui.toast(surface === "vscode" ? "Copied. Replace the original text in your draft." : "Copied. Paste into your draft.");
    }
    catch {
        redraw($, "Copied. Paste into your draft.");
    }
}
export async function openPaste($) {
    const opened = await $.ui.open({ id: PANE, title: "Tokemizer Paste", focus: true, closeOnEscape: true, rows: 10 });
    return opened.isPlaced ? {} : { text: "Open Tokemizer Paste in an interactive Claude Code session." };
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
export function renderPaste($, event) {
    const { Box, Button, Code, Input, Text } = $.ui.resolve(event);
    const receipt = review;
    const current = operation;
    const rows = [];
    const fromDraft = event.surface === "vscode";
    if (!current && !receipt && fromDraft) {
        rows.push(Text({ children: ["Paste the source into Claude’s draft."] }));
        rows.push(Button({
            key: "prepare", label: "Prepare draft", variant: "primary", onPress: async () => {
                const { text } = await $.prompt.read();
                if (text.trim())
                    void prepare($, event.surface, text);
                else if (!operation && !review)
                    redraw($, "Paste text to prepare.");
            },
        }));
    }
    else if (!current && !receipt) {
        rows.push(Input({
            key: "paste", label: "Paste a log or diff", rows: 3, autoFocus: true, value: source,
            submitLabel: "Prepare",
            onInput: text => { if (!operation)
                source = text; },
            onSubmit: text => { void prepare($, event.surface, text); },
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
                redraw($, "Cancelled.");
            },
        }));
    }
    else if (!operation && receipt) {
        rows.push(Button({ key: "copy", label: "Copy", variant: "primary", onPress: () => copy($, event.surface, receipt) }));
    }
    if (receipt) {
        const pages = Math.ceil(receipt.text.length / MAX_PREVIEW_CHARS);
        if (pages > 1) {
            rows.push(Text({ children: [`Page ${page + 1} of ${pages}`] }));
            if (page > 0)
                rows.push(Button({ label: "Previous page", onPress: () => { page--; $.ui.invalidate("ui.render"); } }));
            if (page + 1 < pages)
                rows.push(Button({ label: "Next page", onPress: () => { page++; $.ui.invalidate("ui.render"); } }));
        }
        const visible = receipt.text.slice(page * MAX_PREVIEW_CHARS, (page + 1) * MAX_PREVIEW_CHARS);
        rows.push(fromDraft ? Code({ source: visible }) : Text({ children: [visible], mono: true }));
    }
    return Box({ flexDirection: "column", children: rows });
}
