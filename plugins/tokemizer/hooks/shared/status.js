import { RECHECK_AFTER_MS } from "./contract.js";
export function statusOf(input) {
    return {
        signed_in: input.signedIn,
        workspace: !input.approved ? "not_approved" : !input.enabled ? "off" : input.paused ? "paused" : "on",
        strict: input.strict && input.canHold,
        best_effort_hold: !input.canHold,
        today_saved_tokens: input.signedIn ? input.savedToday ?? null : null,
        last_success: input.signedIn ? input.lastSuccess ?? null : null,
        missing: input.nodeAvailable === false ? "node"
            : !input.signedIn ? "sign_in"
                : input.gitAvailable === false ? "git"
                    : !input.approved ? "approval" : null,
    };
}
export function formatStatus(status) {
    const line = !status.signed_in ? "Tokemizer: signed out" : `Tokemizer: ${status.workspace.replaceAll("_", " ")}`;
    const detail = [
        status.today_saved_tokens === null ? null : `Saved today: ${status.today_saved_tokens} tokens`,
        status.last_success === null ? null : `Last used: ${status.last_success}`,
        status.best_effort_hold ? "This host cannot guarantee a hold if it stops the hook."
            : status.strict ? "Strict mode is on." : null,
    ].filter(Boolean).join("\n");
    return { line, detail };
}
export function pendingRecheck(state, capability, now) {
    const fresh = (at) => at <= now && now - at < RECHECK_AFTER_MS;
    if (state.lastFailure && fresh(state.lastFailure.at))
        return state.lastFailure.reason;
    if (state.pause && fresh(state.pause.at) && state.pause.capabilities.includes(capability))
        return "paused";
    return null;
}
