// The one wording for every Tokemizer Paste UI: the in-chat card, Chrome, VS Code and Claude Code.
export const pasteCopy = {
    title: "Tokemizer Paste",
    source: "Paste text",
    sourcePlaceholder: "Paste a prompt, log, or diff",
    optimize: "Optimize",
    optimizeMax: "Optimize (Max · server)",
    optimizing: "Optimizing…",
    optimizedLocal: "Optimized on this device",
    shareFile: "Share file",
    shareNote: "Share file creates a searchable reference to the permitted text for up to 1 hour.",
    sharing: "Sharing…",
    automatic: "Optimize on paste here",
    cost: "Only successful optimizations & PII removals (if enabled) will count toward your plan.",
    copy: "Copy",
    copyOptimized: "Copy optimized text",
    ready: "Ready to copy",
    addedTitle: "Added to draft",
    originalTitle: "Original in draft",
    redactedTitle: "Redacted text in draft",
    notSent: "Not sent",
    copyRedacted: "Copy redacted text",
    addToDraft: "Add to draft",
    addOriginal: "Add original to draft",
    copyOriginal: "Copy original",
    repasteOriginal: "Paste original again",
    edit: "Edit input",
    close: "Close",
    cancel: "Cancel",
    cancelHelp: "Stop optimizing. Your text stays unchanged.",
    retry: "Retry",
    copied: "Copied. Paste it into your message.",
    copying: "Copying…",
    copyManually: "Press Ctrl+C, then paste it into your message.",
    pending: "Tokemizer is still optimizing the paste. Wait or cancel the paste before sending.",
    reviewBeforeSend: "Finish or cancel the pending paste before sending.",
    added: "Added to draft. Not sent.",
    originalPasted: "Original added to draft. Not sent.",
    pasteOriginal: "Paste again to use the original.",
    checking: "Checking access…",
    expired: "Expired. Optimize again.",
    failed: "Could not optimize this text.",
    planUsage: "Counts toward your plan",
    unchanged: "No tokens saved · No charge",
    signIn: "Reconnect Tokemizer to optimize again.",
    quota: "Check your Tokemizer plan and usage to continue.",
    rateLimited: "Too many requests. Try again shortly.",
    timedOut: "Optimization timed out.",
    cancelled: "Cancelled.",
    tooLarge: "Text is over 200 KB.",
    paused: "Tokemizer Paste is paused here.",
    redactionBlocked: "Tokemizer couldn’t safely mask sensitive text. Edit the text and try again.",
    redactionApplied: "Sensitive text redacted",
    redactedNoSaving: "Sensitive text redacted · No tokens saved",
};
export const pasteCopyIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 4V3H3v12h1"/></svg>';
export const pastePrivacy = {
    title: "Privacy & usage",
    rules: "Standard can reduce text on your device. For local results, Tokemizer receives counts and fingerprints for approval. Server processing, including Max, sends the text to Tokemizer before it reaches your draft.",
    processing: "“Privacy policy permits” means the original passes your account’s redaction rules. Built-in rules are on by default for emails, phone numbers, IDs, passwords, and API tokens. Custom rules also apply. The standard savings plan charges $0.40 per million tokens saved plus $0.00001 once per prompt changed by redaction or canonical mapping, even on your device.",
    settings: "In PII Removal, use Default Rules (OOTB) to turn individual rules on or off. In My Custom Rules, add, edit, or delete patterns and replacements. Changes apply across apps connected to this account.",
    policyUrl: "https://www.tokemizer.com/privacy",
    settingsUrl: "https://www.tokemizer.com/pii-removal",
};
export const invalidPasteKey = "Could not connect. Check your API key and try again.";
export function createPastePrivacy() {
    const help = document.createElement("details");
    help.id = "privacy-help";
    const title = document.createElement("summary");
    title.id = "privacy-title";
    title.textContent = pastePrivacy.title;
    help.append(title);
    for (const [text, label, href] of [
        [pastePrivacy.rules],
        [pastePrivacy.processing, "Tokemizer Privacy Policy", pastePrivacy.policyUrl],
        [pastePrivacy.settings, "Open PII Removal", pastePrivacy.settingsUrl],
    ]) {
        const paragraph = document.createElement("p");
        if (text === pastePrivacy.processing)
            paragraph.id = "paste-cost";
        paragraph.textContent = text;
        if (href) {
            const link = document.createElement("a");
            Object.assign(link, { textContent: label, href, target: "_blank", rel: "noopener noreferrer" });
            paragraph.append(" ", link);
        }
        help.append(paragraph);
    }
    return help;
}
export function redactionLine(redactions) {
    return redactions === "redacted" ? pasteCopy.redactionApplied
        : redactions > 0 ? `${redactions} ${redactions === 1 ? "item" : "items"} redacted` : "";
}
export function tokenSummary(before, after) {
    const saved = before - after;
    const percent = Math.floor((100 * saved) / before);
    return {
        counts: `${before.toLocaleString()} → ${after.toLocaleString()} tokens`,
        saving: `${saved.toLocaleString()} saved (${percent}%)`,
    };
}
export function renderSavings(target, { before, after, redactions }) {
    if (after >= before) {
        target.textContent = redactions ? pasteCopy.redactedNoSaving : pasteCopy.unchanged;
        return;
    }
    const { counts, saving } = tokenSummary(before, after);
    const delta = document.createElement("strong");
    delta.textContent = saving;
    target.replaceChildren(counts + " ", delta);
    const note = redactionLine(redactions);
    if (note) {
        const redaction = document.createElement("span");
        redaction.className = "redaction";
        redaction.textContent = " " + note;
        target.append(redaction);
    }
}
export function savedLine(before, after, redactions = 0) {
    const redacted = redactionLine(redactions);
    if (before <= after)
        return redacted ? pasteCopy.redactedNoSaving : pasteCopy.unchanged;
    const { counts, saving } = tokenSummary(before, after);
    return [counts, saving, redacted].filter(Boolean).join(" · ");
}
