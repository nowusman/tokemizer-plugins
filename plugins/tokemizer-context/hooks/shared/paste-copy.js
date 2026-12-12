// The one wording for every Tokemizer Paste UI: the in-chat card, Chrome, VS Code and Claude Code.
export const pasteCopy = {
    title: "Tokemizer Paste",
    source: "Paste text",
    sourcePlaceholder: "Paste a prompt, log, or diff",
    optimize: "Optimize text",
    optimizing: "Optimizing…",
    optimized: "Optimized",
    optimizedLocal: "Optimized on this device",
    chooseFile: "Choose file",
    shareFile: "Share file",
    shareNote: "Share to make the permitted text available for exact-line recovery for up to 1 hour.",
    sharing: "Sharing…",
    automatic: "Auto-optimize pastes in this app",
    cost: "Successful optimizations count toward your plan, even if you discard the result.",
    hostedCost: "Optimizing sends text to Tokemizer. Successful optimizations count toward your plan, even if you discard the result.",
    copy: "Copy optimized text",
    copyHelp: "Copy the optimized text.",
    addToDraft: "Add to draft",
    addOriginal: "Add original to draft",
    copyOriginal: "Copy original",
    repasteOriginal: "Paste original again",
    edit: "Edit text",
    close: "Close",
    cancel: "Cancel",
    cancelHelp: "Stop optimizing. Your text stays unchanged.",
    retry: "Retry",
    copied: "Copied. Paste it into your message.",
    copying: "Copying…",
    copyManually: "Press Ctrl+C, then paste it into your message.",
    pending: "Tokemizer is still optimizing the paste. Wait or cancel the paste before sending.",
    reviewBeforeSend: "Finish or cancel the pending paste before sending.",
    added: "Added to draft. Review it before sending.",
    originalPasted: "Original added to draft.",
    pasteOriginal: "Paste again to use the original.",
    checking: "Checking access…",
    expired: "Expired. Optimize again.",
    failed: "Could not optimize this text.",
    noSaving: "No tokens saved.",
    signIn: "Reconnect Tokemizer to optimize again.",
    quota: "Check your Tokemizer plan and usage to continue.",
    rateLimited: "Too many requests. Try again shortly.",
    timedOut: "Optimization timed out.",
    cancelled: "Cancelled.",
    tooLarge: "Text is over 200 KB.",
    paused: "Tokemizer Paste is paused here.",
    redacted: "Your policy requires a redacted copy.",
    redactionApplied: "Sensitive text redacted",
};
export const invalidPasteKey = "Could not connect. Check your API key and try again.";
export function redactionLine(redactions) {
    return redactions === "redacted" ? pasteCopy.redactionApplied
        : redactions > 0 ? `${redactions} ${redactions === 1 ? "item" : "items"} redacted` : "";
}
export function savedLine(before, after, redactions = 0) {
    const percent = before > 0 ? Math.floor((100 * (before - after)) / before) : 0;
    const redacted = redactionLine(redactions);
    return `${(before - after).toLocaleString()} fewer tokens (${percent}%)` + (redacted ? ` · ${redacted}` : "");
}
