// The one wording for every Tokemizer Paste UI: the in-chat card, Chrome, VS Code and Claude Code.
export const pasteCopy = {
    title: "Tokemizer Paste",
    source: "Paste text",
    sourcePlaceholder: "Paste a prompt, log, or diff",
    optimize: "Optimize",
    optimizing: "Optimizing…",
    shareFile: "Share file",
    shareNote: "Share file creates a searchable reference to the permitted text for up to 1 hour.",
    sharing: "Sharing…",
    automatic: "Optimize on paste",
    automaticTooltip: "Automatically optimize pasted text using the selected mode.",
    cost: "Only successful optimizations & PII removals (if enabled) will count toward your plan.",
    copy: "Copy",
    copyOptimized: "Copy optimized text",
    ready: "Ready to copy",
    readyToAdd: "Ready to add",
    adding: "Adding to draft…",
    checkDraft: "Check your draft before copying",
    addedTitle: "Added to draft",
    originalTitle: "Original in draft",
    redactedTitle: "Redacted text in draft",
    notSent: "Not sent",
    copyRedacted: "Copy redacted text",
    addToDraft: "Add to draft",
    draftUnavailableLabel: "Add to draft unavailable",
    draftUnavailableTooltip: "Auto add optimized prompt to message draft is unavailable on this client.",
    draftUnavailable: "This view can’t add to your draft. Copy the result into chat.",
    addOriginal: "Add original to draft",
    copyOriginal: "Copy original",
    edit: "Edit input",
    editResult: "Edit result",
    newPaste: "New paste",
    clear: "Clear",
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
    tooLarge: "Text is over 200,000 characters.",
    paused: "Tokemizer Paste is paused here.",
    redactionBlocked: "Tokemizer couldn’t safely mask sensitive text. Edit the text and try again.",
    redactionApplied: "Sensitive text redacted",
    redactedNoSaving: "Sensitive text redacted · No tokens saved",
};
export const pasteCopyIcon = '<svg aria-hidden="true" viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 4V3H3v12h1"/></svg>';
export const automationCopy = {
    title: "Automatic optimization",
    local: "Install the optional add-on to shorten eligible tool output in supported local coding apps. Paste works without it.",
    independence: "Paste works without the add-on.",
};
export const pastePrivacy = {
    title: "Privacy & usage",
    reduction: "Standard can shorten small pastes on your device. Larger pastes and Max use the Tokemizer server. Both modes need a connection.",
    settings: "Manage which sensitive text Tokemizer masks. Your default and custom PII rules apply across connected apps.",
    settingsLabel: "Open PII Removal",
    settingsUrl: "https://www.tokemizer.com/pii-removal",
};
export const invalidPasteKey = "Could not connect. Check your API key and try again.";
export function createPastePrivacy() {
    const help = document.createElement("details");
    help.id = "privacy-help";
    const title = document.createElement("summary");
    title.id = "privacy-title";
    title.textContent = pastePrivacy.title;
    const reduction = document.createElement("p");
    reduction.textContent = pastePrivacy.reduction;
    const settings = document.createElement("p");
    const content = document.createElement("div");
    content.className = "paste-disclosure";
    const link = document.createElement("a");
    Object.assign(link, { textContent: pastePrivacy.settingsLabel, href: pastePrivacy.settingsUrl, target: "_blank", rel: "noopener noreferrer" });
    settings.textContent = pastePrivacy.settings;
    content.append(reduction, settings, link);
    help.append(title, content);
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
