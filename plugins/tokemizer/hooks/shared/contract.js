/** Shared, serializable copy and thresholds for local and hosted integrations. */
export const MIN_AUTO_REMOTE_CHARS = 2_000;
export const MAX_BYTES = 200_000;
export const PREPARE_DEADLINE_MS = 3_000;
export const PASTE_DEADLINE_MS = 8_000;
export const RECHECK_AFTER_MS = 300_000;
export const LOCAL_LOG_MAX_BYTES = 8_192;
export const LOCAL_LOG_MIN_SAVING = 0.20;
export const CHROME_DIAGNOSTIC_MIN_CHARS = 800;
export const CHROME_DIAGNOSTIC_MIN_LINES = 12;
export const DEFAULT_INPUTS = ["output", "read", "recovery"];
export const REASON_CODES = ["signed_out", "quota", "timeout", "offline", "too_large", "no_reduction", "unsupported", "paused", "error"];
export const contract = {
    version: "0.2.6",
    constants: { MIN_AUTO_REMOTE_CHARS, MAX_BYTES, PREPARE_DEADLINE_MS, PASTE_DEADLINE_MS, RECHECK_AFTER_MS,
        LOCAL_LOG_MAX_BYTES, LOCAL_LOG_MIN_SAVING, CHROME_DIAGNOSTIC_MIN_CHARS, CHROME_DIAGNOSTIC_MIN_LINES },
    defaultInputs: DEFAULT_INPUTS,
    reasonCodes: REASON_CODES,
    notices: {
        signed_out: "Tokemizer is signed out.",
        quota: "Tokemizer paused: usage limit reached. Your tools keep working.",
        node: "Tokemizer needs Node.js 20+ for this tool. Everything else works as usual.",
        git: "Install Git to use Tokemizer workspace features in this repository.",
        withheld: "Tokemizer withheld this item.",
        confirm: "Confirm in your browser",
    },
    tools: {
        expand_context: "Read exact lines or find text in a shared source.",
        tokemizer: "Manage Tokemizer sign-in and workspace approval or check status.",
        search_workspace: "Find a literal error, stack frame or identifier in approved files, with paths, source versions and lines.",
        read_workspace_context: "Read an approved file by path as a prepared view, or exact line ranges from up to eight selections.",
        diff_workspace_file: "Review what changed in an approved file using its exact Git patch instead of a full read.",
    },
    actions: ["sign_in", "on", "off", "revoke", "status"],
    statusFields: ["signed_in", "workspace", "strict", "best_effort_hold", "today_saved_tokens", "last_success", "missing"],
};
