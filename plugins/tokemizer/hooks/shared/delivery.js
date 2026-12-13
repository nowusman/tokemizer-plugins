import { MAX_BYTES, MIN_AUTO_REMOTE_CHARS } from "./contract.js";
function protectedSpans(text) {
    const spans = [];
    let depth = 0;
    let start = 0;
    // Tag matching only needs the text through the last complete delimiter.
    const complete = text.slice(0, text.lastIndexOf(">") + 1);
    for (const tag of complete.matchAll(/<(\/)?protect\b([^>]*)>/gi)) {
        if (tag[1]) {
            if (depth === 0 || tag[2].trim())
                return null;
            depth--;
            if (depth === 0)
                spans.push(text.slice(start, tag.index + tag[0].length));
        }
        else {
            if (depth === 0)
                start = tag.index;
            depth++;
        }
    }
    return depth === 0 ? spans : null;
}
export function validPreparedText(raw, output) {
    if (typeof output !== "string" || !output.trim() || output.includes("\0") || output.includes("<<tzm:ccr:"))
        return false;
    const spans = protectedSpans(raw);
    return spans !== null && JSON.stringify(protectedSpans(output)) === JSON.stringify(spans);
}
/** The adapter determines scope and local/explicit eligibility; no I/O occurs here. */
export function classifyItem(item) {
    if (!item.inScope)
        return "out_of_scope";
    if (item.bytes > MAX_BYTES)
        return "too_large";
    if (!item.qualifiesBelowGate && item.chars < MIN_AUTO_REMOTE_CHARS)
        return "below_gate";
    return "eligible";
}
/**
 * Section 4.2. Pass means leave the host event untouched, never copy or reinsert text.
 * The item class is fixed at entry. A pending operation whose destination or local
 * approval changed uses discarded, not a new classification. Only an acknowledged
 * release can supply replacement text, regardless of local/hosted/combined origin.
 */
export function decideDelivery(item, strict, outcome) {
    if (outcome.kind === "not_attempted" || outcome.kind === "prepare_failed") {
        switch (item) {
            case "out_of_scope":
            case "below_gate":
                return { kind: "pass" };
            case "eligible":
            case "too_large":
                return { kind: strict ? "hold" : "pass" };
            default:
                return { kind: "hold" };
        }
    }
    // An ineligible item cannot have a legitimate preparation or release result.
    if (item !== "eligible")
        return { kind: "hold" };
    switch (outcome.kind) {
        case "released":
            return typeof outcome.text === "string" ? { kind: "deliver", text: outcome.text } : { kind: "hold" };
        case "no_reduction":
            return { kind: outcome.originalPermitted === true ? "pass" : "hold" };
        case "discarded":
            return { kind: !strict && outcome.originalAvailable === true ? "pass" : "hold" };
        case "commit_failed":
            return { kind: !strict && outcome.originalAvailable === true && outcome.failure === "transport" ? "pass" : "hold" };
        default:
            return { kind: "hold" };
    }
}
/**
 * A failed commit cannot grant the original, but it cannot revoke a permission the
 * decision already gave either. Only an explicit server denial (privacy, policy,
 * conflict or an unverifiable response) withholds a permitted original.
 */
export function commitFailure(result, originalAvailable) {
    const denied = result.kind === "denied" && !["quota", "signed_out", "paused", "timeout", "offline"].includes(result.reason);
    return { kind: "commit_failed", failure: denied ? "denied" : "transport", originalAvailable };
}
