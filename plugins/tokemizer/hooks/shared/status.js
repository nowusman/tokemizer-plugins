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
    const line = !status.signed_in ? "Tokemizer: signed out" : status.workspace === "not_approved"
        ? "Tokemizer: connected" : `Tokemizer: ${status.workspace}`;
    const detail = [
        status.today_saved_tokens === null ? null : `Saved today: ${status.today_saved_tokens} tokens`,
        status.last_success === null ? null : `Last used: ${status.last_success}`,
        status.best_effort_hold ? "This host cannot guarantee a hold if it stops the hook."
            : status.strict ? "Strict mode is on." : null,
    ].filter(Boolean).join("\n");
    return { line, detail };
}
