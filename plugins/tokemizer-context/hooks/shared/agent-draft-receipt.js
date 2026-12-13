export function isHexDigest(value) {
    return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
export async function draftDigest(text) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
export async function localReceipt(source, result, profile, policyVersion, copyVersion) {
    const [input, output, permitted] = await Promise.all([
        draftDigest(source), draftDigest(result.optimized_output),
        result.permitted_text === undefined ? undefined : draftDigest(result.permitted_text),
    ]);
    return {
        profile, policy_version: policyVersion, copy_version: copyVersion,
        input_chars: Array.from(source).length, input_bytes: new TextEncoder().encode(source).length,
        input_tokens: result.original_tokens, permitted_tokens: result.privacy_normalized_tokens,
        delivered_tokens: result.optimized_tokens, redaction_count: result.redaction_count,
        canonical_applied: result.canonical_applied,
        input_sha256: input, permitted_sha256: permitted ?? input, output_sha256: output,
    };
}
export function isRedactionOnlyReceipt(proof) {
    return proof?.status === "optimized" && proof.reason === "privacy_normalized"
        && proof.representation === "redacted" && proof.saved_tokens === 0
        && typeof proof.delivered_tokens === "number" && Number.isSafeInteger(proof.delivered_tokens)
        && proof.delivered_tokens > 0 && proof.delivered_tokens === proof.permitted_tokens;
}
export function sameDraftReceipt(preview, released) {
    return !!released && ["schema_version", "source_version", "operation_id", "policy_version", "draft_request_id",
        "status", "reason", "representation", "input_tokens", "permitted_tokens", "delivered_tokens", "saved_tokens",
        "tokenizer", "estimated"].every(key => released[key] === preview[key]);
}
export function validOptimizedReceipt(proof) {
    return proof.schema_version === 1 && proof.status === "optimized"
        && typeof proof.tokenizer === "string" && !!proof.tokenizer && typeof proof.estimated === "boolean"
        && typeof proof.input_tokens === "number" && Number.isSafeInteger(proof.input_tokens) && proof.input_tokens > 0
        && typeof proof.delivered_tokens === "number" && Number.isSafeInteger(proof.delivered_tokens) && proof.delivered_tokens > 0
        && typeof proof.permitted_tokens === "number" && Number.isSafeInteger(proof.permitted_tokens)
        && proof.saved_tokens === proof.permitted_tokens - proof.delivered_tokens
        && (proof.saved_tokens > 0 ? proof.reason === "reduced" : isRedactionOnlyReceipt(proof));
}
export async function matchesDraftReceipt(result, requestId, original) {
    const proof = result?.preparation_receipt;
    if (!result || proof?.schema_version !== 1 || proof.draft_request_id !== requestId
        || !isHexDigest(proof.operation_id) || !isHexDigest(proof.source_version)
        || !isHexDigest(proof.policy_version) || proof.policy_version !== result.policy_version
        || (proof.representation !== "original" && proof.representation !== "redacted")
        || typeof proof.tokenizer !== "string" || typeof proof.estimated !== "boolean"
        || typeof proof.input_tokens !== "number" || !Number.isSafeInteger(proof.input_tokens) || proof.input_tokens < 1
        || proof.input_tokens !== result.original_tokens
        || proof.permitted_tokens !== result.privacy_normalized_tokens)
        return false;
    if (result.status === "no_reduction") {
        if (proof.status !== "unchanged" || proof.reason !== "original_available"
            || proof.representation !== "original" || proof.permitted_tokens !== proof.input_tokens
            || proof.delivered_tokens !== 0 || proof.saved_tokens !== 0)
            return false;
    }
    else if (result.status !== "optimized" || !validOptimizedReceipt(proof)
        || proof.delivered_tokens !== result.optimized_tokens
        || proof.saved_tokens !== result.token_savings)
        return false;
    const originalSource = proof.source_version === await draftDigest(original);
    if (originalSource !== (proof.representation === "original"))
        return false;
    const output = result.optimized_output;
    if (typeof output === "string" && output.includes(original))
        return false;
    if (proof.reason === "privacy_normalized" || result.status === "optimized" && result.token_savings === 0) {
        if (!isRedactionOnlyReceipt(proof))
            return false;
        return !("optimized_output" in result)
            || typeof output === "string" && Boolean(output.trim()) && await draftDigest(output) === proof.source_version;
    }
    return true;
}
