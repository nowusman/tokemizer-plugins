/** Shared, serializable copy and limits for local and hosted integrations. */
import profile from "./paste-log-profile.js";
export const LOCAL_LOG_DEFAULT_MAX_CHARS = profile.default_max_chars;
export const LOCAL_LOG_HARD_MAX_CHARS = profile.hard_max_chars;
// Not a limit on what the server receives. Below this size an outline or a redirected read costs the agent
// more in extra calls than it saves, and checking exact text, which cannot shrink, is not worth a request.
export const MIN_EXTRA_CALL_CHARS = 1001;
export const MAX_BYTES = 200_000;
export const MAX_DRAFT_DELIVERED_TOKENS = 32_768;
export const PREPARE_DEADLINE_MS = 3_000;
export const PASTE_DEADLINE_MS = 30_000;
export const RECHECK_AFTER_MS = 300_000;
export const DEFAULT_INPUTS = ["output", "read", "recovery"];
export const REASON_CODES = ["signed_out", "quota", "timeout", "offline", "too_large", "no_reduction", "unsupported", "paused", "error", "local_limit_changed", "local_policy_changed"];
export const contract = {
    version: "0.3.7",
    constants: { MIN_EXTRA_CALL_CHARS, MAX_BYTES, PREPARE_DEADLINE_MS, PASTE_DEADLINE_MS, RECHECK_AFTER_MS,
        LOCAL_LOG_DEFAULT_MAX_CHARS, LOCAL_LOG_HARD_MAX_CHARS },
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
        tokemizer: "Manage sign-in and workspace approval or check status. Workspace approval applies to workspace tools and hooks only. Paste requires sign-in.",
        search_workspace: "Find a literal error, stack frame or identifier in approved files, with paths, source versions and lines.",
        read_workspace_context: "Read an approved file by path as a prepared view, or exact line ranges from up to eight selections.",
        diff_workspace_file: "Review what changed in an approved file using its exact Git patch instead of a full read.",
    },
    actions: ["sign_in", "on", "off", "revoke", "status"],
    statusFields: ["signed_in", "workspace", "workspace_available", "strict", "best_effort_hold", "today_saved_tokens", "last_success", "missing"],
};
