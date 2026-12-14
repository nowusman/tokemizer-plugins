import { Headers, timeoutSignal } from "../web.js";
import { contract, LOCAL_LOG_HARD_MAX_CHARS, LOCAL_POLICY_TTL_MS, MAX_BYTES, PREPARE_DEADLINE_MS } from "./contract.js";
import { localLogProfile, withinPasteLimit } from "./reduce.js";
import { draftDigest as digestText, isRedactionOnlyReceipt, localReceipt, matchesDraftReceipt, sameDraftReceipt, validOptimizedReceipt } from "./agent-draft-receipt.js";
export const MAX_DRAFT_DELIVERED_TOKENS = 32_768;
// A snapshot can start a local computation only. It never authorizes a copy, upload or release.
export function createLocalPasteCache() {
    let grant;
    return {
        get(identity, text) {
            const age = grant ? Date.now() - grant.at : -1;
            if (grant?.identity === identity && age >= 0 && age < LOCAL_POLICY_TTL_MS &&
                withinPasteLimit(text, grant.info.localMaxChars ?? 0))
                return grant.info;
        },
        remember(identity, info) {
            if (info !== grant?.info)
                grant = { identity, info, at: Date.now() };
        },
        clear() { grant = undefined; },
    };
}
const hash = (x) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const integer = (x) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const name = (s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
function object(x) {
    return x !== null && typeof x === "object" && !Array.isArray(x) ? x : {};
}
function receiptProjection(receipt) {
    const proof = {};
    for (const k of ["schema_version", "input_tokens", "permitted_tokens", "delivered_tokens", "saved_tokens"])
        if (integer(receipt[k]))
            proof[k] = receipt[k];
    for (const k of ["draft_request_id", "operation_id", "source_version", "policy_version"])
        if (hash(receipt[k]))
            proof[k] = receipt[k];
    for (const k of ["status", "reason", "tokenizer", "representation"])
        if (typeof receipt[k] === "string" && /^[A-Za-z0-9._:-]{1,96}$/.test(receipt[k]))
            proof[k] = receipt[k];
    if (typeof receipt.estimated === "boolean")
        proof.estimated = receipt.estimated;
    return proof;
}
function cardProjection(d, h, released = false) {
    const receipt = object(d.preparation_receipt);
    if (receipt.schema_version !== 1)
        return {};
    const cardResult = { status: released ? "optimized" : "no_reduction", preparation_receipt: receiptProjection(receipt) };
    for (const k of ["original_tokens", "privacy_normalized_tokens", "optimized_tokens", "token_savings", "redaction_count"])
        if (integer(d[k]))
            cardResult[k] = d[k];
    for (const [k, header] of [["policy_version", "X-Tokemizer-Policy-Version"], ["copy_version", "X-Tokemizer-Draft-Copy-Version"]]) {
        const v = d[k] ?? h.get(header);
        if (hash(v))
            cardResult[k] = v;
    }
    if (released)
        cardResult.optimized_output = d.optimized_output;
    return { cardResult };
}
export class AgentApiError extends Error {
    reason;
    denied;
    constructor(reason, denied = false) {
        super(reason);
        this.reason = reason;
        this.denied = denied;
    }
}
function saved(headers) {
    const h = headers.get("X-Tokemizer-Saved-Today");
    if (h === null || !/^\d+$/.test(h) || !integer(Number(h)))
        throw new AgentApiError("unsupported", true);
    return Number(h);
}
function paused(headers) {
    return (headers.get("X-Tokemizer-Paused") ?? "").split(",").map(s => s.trim()).filter(Boolean);
}
export function localLogLimit(headers) {
    const value = headers.get("X-Tokemizer-Local-Log-Max-Chars");
    if (value && /^[0-9]+$/.test(value) && Number(value) >= 1 && Number(value) <= LOCAL_LOG_HARD_MAX_CHARS) {
        return Number(value);
    }
}
function rejected(status, body) {
    const d = object(body.detail ?? body);
    if (body.original_available === false || object(body.preparation_receipt).representation === "redacted" || d.original_available === false ||
        object(d.preparation_receipt).representation === "redacted")
        return new AgentApiError("error", true);
    if (["privacy_conflict", "unsafe_input", "policy_changed", "operation_conflict", "local_reduction_rejected"].includes(String(d.reason))) {
        return new AgentApiError("error", true);
    }
    if (status === 422 && d.reason === "local_limit_changed")
        return new AgentApiError("local_limit_changed");
    if (status === 422 && d.reason === "local_policy_changed")
        return new AgentApiError("local_policy_changed", true);
    if (d.reason === "paused")
        return new AgentApiError("paused");
    if (d.reason === "expired")
        return new AgentApiError("timeout", true);
    if (status === 401 || status === 403)
        return new AgentApiError("signed_out");
    if (status === 402)
        return new AgentApiError("quota");
    if (status === 408 || status === 504)
        return new AgentApiError("timeout");
    return new AgentApiError("error", d.status === "blocked" || [404, 409, 422].includes(status));
}
export function createAgentTransport(io, options) {
    const origin = new URL(options.origin);
    if (origin.pathname !== "/" || origin.username || origin.password || origin.search || origin.hash ||
        !(origin.protocol === "https:" || (origin.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname))) ||
        !name(options.host) || !options.credential.value.trim())
        throw new AgentApiError("unsupported");
    const oauth = options.credential.kind === "bearer";
    const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
    const headers = new Headers({ "X-Tokemizer-Client": options.host + "/" + contract.version });
    headers.set(oauth ? "Authorization" : "X-API-Key", (oauth ? "Bearer " : "") + options.credential.value);
    return (target, init, signal) => {
        const u = new URL(target, origin);
        if (u.origin !== origin.origin || u.username || u.password || u.hash ||
            !(u.pathname === endpoint || u.pathname === endpoint + "/commit") ||
            [...u.searchParams].some(([k, v]) => k === "site" ? !name(v) : !["local_policy", "remove_pii"].includes(k) || !["true", "false"].includes(v))) {
            throw new AgentApiError("unsupported", true);
        }
        const h = new Headers(headers);
        if (init.body !== undefined)
            h.set("Content-Type", "application/json");
        return io.fetch(u, { method: init.method, body: init.body, headers: h, signal,
            redirect: "error", cache: "no-store", credentials: "omit" });
    };
}
// One instance per authenticated grant. No caching or implicit retry across account changes.
export function createAgentApi(io, options) {
    const fetchDraft = createAgentTransport(io, options);
    const oauth = options.credential.kind === "bearer";
    const endpoint = oauth ? "/api/mcp/agent/drafts" : "/api/v1/optimize";
    async function request(path, deadlineAt, body, capability, caller) {
        // Cancelling this item withdraws its destination: neither original nor prepared text is deliverable.
        const cancelled = () => { if (caller?.aborted)
            throw new AgentApiError("timeout", true); };
        cancelled();
        const remaining = Math.floor(deadlineAt - io.now());
        if (!Number.isSafeInteger(remaining) || remaining <= 0 || remaining > 2147483647)
            throw new AgentApiError("timeout");
        const timeout = timeoutSignal(remaining);
        const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
        let response, data = {};
        try {
            response = await fetchDraft(endpoint + path, { method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined }, signal);
            if (response.status !== 204) {
                const raw = await response.text();
                try {
                    data = object(JSON.parse(raw));
                }
                catch { /* status is authoritative; invalid 2xx is held below */ }
            }
        }
        catch {
            if (response?.ok)
                throw new AgentApiError(signal.aborted ? "timeout" : "unsupported", true);
            if (response) {
                const error = rejected(response.status, {});
                if (error.denied)
                    throw error;
                cancelled();
                throw error;
            }
            cancelled();
            throw new AgentApiError(signal.aborted ? "timeout" : "offline");
        }
        // An explicit privacy denial takes precedence over a concurrent pause or local timeout.
        if (!response.ok) {
            const error = rejected(response.status, data);
            if (error.denied)
                throw error;
            cancelled();
            throw error;
        }
        cancelled();
        if (capability && paused(response.headers).includes(capability)) {
            // Suppress delivery of any successful response already carrying a protected decision.
            if (data.original_available === false || object(data.preparation_receipt).representation === "redacted" || data.status === "blocked")
                throw new AgentApiError("paused", true);
            throw new AgentApiError("paused");
        }
        return { response, data };
    }
    return {
        async access(deadlineAt = io.now() + PREPARE_DEADLINE_MS, removePii, signal) {
            const { response, data } = await request("?local_policy=true" + (removePii === undefined ? "" : "&remove_pii=" + String(removePii)), deadlineAt, undefined, undefined, signal);
            const h = response.headers, account = h.get("X-Tokemizer-Account"), policyVersion = h.get("X-Tokemizer-Policy-Version"), copyVersion = h.get("X-Tokemizer-Draft-Copy-Version"), localProfile = h.get("X-Tokemizer-Local-Log-Profile");
            if (![200, 204].includes(response.status) || !hash(account) || !hash(policyVersion) || !hash(copyVersion))
                throw new AgentApiError("unsupported");
            return { account, policyVersion, copyVersion, savedToday: saved(h), paused: paused(h), localProfile: localProfile ?? undefined,
                localMaxChars: localLogLimit(h), ...(data.local_policy ? { localPolicy: data.local_policy } : {}) };
        },
        async prepare(input) {
            const { operationId, capability, deadlineAt, text } = input;
            if ((input.policy !== undefined && !["context", "strict_shrink"].includes(input.policy)) || (input.removePii !== undefined && typeof input.removePii !== "boolean") || (input.representation && input.policy === "strict_shrink") || !hash(operationId) || !name(capability) || !text.trim() || text.includes("\0") || (input.representation === "outline" ? input.exact || !["python", "typescript", "tsx"].includes(input.language ?? "") : input.representation !== undefined || input.language !== undefined))
                return { kind: "failed", reason: "unsupported" };
            if (new TextEncoder().encode(text).length > MAX_BYTES)
                return { kind: "failed", reason: "too_large" };
            if (input.budget !== undefined && (!integer(input.budget) || input.budget < 1 || input.budget > MAX_DRAFT_DELIVERED_TOKENS))
                return { kind: "failed", reason: "unsupported" };
            try {
                // Use allow-listed fields; the OAuth route enforces the same draft contract.
                const { data, response } = await request("", deadlineAt, { prompt: text, deferred_delivery: true,
                    draft_request_id: operationId, draft_policy: input.policy ?? "context", capability, ...(input.removePii !== undefined && { remove_pii: input.removePii }),
                    ...(input.representation && { representation: input.representation, language: input.language }),
                    ...(input.exact && { content_hint: "pure_code" }), ...(input.budget && { max_delivered_tokens: input.budget }),
                    ...(!oauth && { pre_send: true, prompt_retention: false, optimization_mode: "conservative",
                        compression_contract: "equivalent_compression", deadline_ms: Math.max(25, Math.floor(deadlineAt - io.now())) }),
                    ...(input.maximum && { optimization_mode: "maximum" }) }, capability, input.signal);
                const r = object(data.preparation_receipt);
                if (input.policy === "strict_shrink" &&
                    (!hash(data.copy_version) || !await matchesDraftReceipt(data, operationId, text)))
                    return { kind: "blocked", reason: "unsupported" };
                const matches = r.draft_request_id === operationId && hash(r.policy_version);
                if (data.status === "optimized" && !("optimized_output" in data) && data.operation_id === operationId &&
                    matches && validOptimizedReceipt(r) && hash(r.operation_id) && hash(r.source_version) &&
                    (r.representation === "original") === (r.source_version === await digestText(text)) &&
                    typeof data.release_token === "string" && data.release_token && typeof data.original_available === "boolean" &&
                    r.representation === (data.original_available ? "original" : "redacted")) {
                    if (input.signal?.aborted)
                        throw new AgentApiError("timeout", true);
                    return { kind: "sealed", operationId, releaseToken: data.release_token, originalAvailable: data.original_available,
                        ...(hash(data.copy_version) && { copyVersion: data.copy_version }),
                        savedTokens: r.saved_tokens, inputTokens: r.input_tokens, policyVersion: r.policy_version, sourceVersion: r.source_version, receipt: receiptProjection(r) };
                }
                if (data.status === "no_reduction" || data.status === "unchanged") {
                    if (r.representation === "redacted" || data.original_available === false)
                        return { kind: "blocked", reason: "no_reduction" };
                    const permission = r.reason === "original_available" ? r.delivered_tokens === 0 : data.status === "unchanged" && ["kept_exact", "no_safe_reduction"].includes(String(r.reason)) && r.delivered_tokens === r.permitted_tokens;
                    const originalPermitted = permission && matches && r.schema_version === 1 && r.status === "unchanged" && r.representation === "original" &&
                        r.saved_tokens === 0 && integer(r.input_tokens) && r.input_tokens > 0 && r.permitted_tokens === r.input_tokens && hash(r.operation_id) && r.source_version === await digestText(text) &&
                        data.original_available !== false && (!("optimized_output" in data) || data.optimized_output === text);
                    if (input.signal?.aborted)
                        throw new AgentApiError("timeout", true);
                    return { kind: "no_reduction", originalPermitted, ...(originalPermitted && cardProjection(data, response.headers)) };
                }
                return { kind: "blocked", reason: data.status === "blocked" ? "error" : "unsupported" };
            }
            catch (e) {
                const err = e instanceof AgentApiError ? e : new AgentApiError("error");
                return { kind: err.denied ? "blocked" : "failed", reason: err.reason };
            }
        },
        async commit(operationId, input) {
            const { sealed, local, capability, deadlineAt } = input;
            if (!hash(operationId) || !name(capability) || (!sealed && !local) ||
                (sealed && sealed.operationId !== operationId))
                return { kind: "denied", reason: "unsupported" };
            try {
                let receipt;
                if (local) {
                    const { profile, policy_version, copy_version, input_chars, input_bytes, input_tokens, permitted_tokens, delivered_tokens, redaction_count, canonical_applied, input_sha256, permitted_sha256, output_sha256 } = local.receipt;
                    if (![policy_version, copy_version, input_sha256, permitted_sha256, output_sha256].every(hash) ||
                        ![input_chars, input_bytes, input_tokens, permitted_tokens, delivered_tokens, redaction_count].every(integer) ||
                        typeof canonical_applied !== "boolean" ||
                        !(delivered_tokens > 0 && delivered_tokens <= permitted_tokens && input_tokens <= input_bytes) ||
                        (redaction_count > 0) !== (input_sha256 !== permitted_sha256) ||
                        (delivered_tokens === permitted_tokens ? !redaction_count || permitted_sha256 !== output_sha256 : delivered_tokens >= input_tokens) ||
                        await digestText(local.text) !== output_sha256)
                        return { kind: "denied", reason: "unsupported" };
                    receipt = { profile, policy_version, copy_version, input_chars, input_bytes, input_tokens, permitted_tokens,
                        delivered_tokens, redaction_count, canonical_applied, input_sha256, permitted_sha256, output_sha256 };
                }
                const { data, response } = await request("/commit", deadlineAt, { operation_id: operationId, capability,
                    ...(sealed && { release_token: sealed.releaseToken }), ...(receipt && { local: receipt }) }, capability, input.signal);
                const r = object(data.preparation_receipt), h = response.headers;
                const copy = h.get("X-Tokemizer-Draft-Copy-Version");
                if ((receipt && copy !== receipt.copy_version) ||
                    (sealed?.copyVersion && (sealed.copyVersion !== copy || data.copy_version !== copy)))
                    return { kind: "denied", reason: "unsupported" };
                if (sealed) {
                    if (data.status !== "optimized" || r.status !== "optimized" || r.draft_request_id !== operationId ||
                        r.policy_version !== sealed.policyVersion || h.get("X-Tokemizer-Policy-Version") !== sealed.policyVersion ||
                        !sameDraftReceipt(sealed.receipt, r) ||
                        r.representation !== (sealed.originalAvailable ? "original" : "redacted") || r.saved_tokens !== sealed.savedTokens ||
                        typeof data.optimized_output !== "string" || !data.optimized_output.trim() ||
                        (sealed.savedTokens === 0 && (!isRedactionOnlyReceipt(r) || await digestText(data.optimized_output) !== sealed.sourceVersion)))
                        return { kind: "denied", reason: "unsupported" };
                    if (input.signal?.aborted)
                        throw new AgentApiError("timeout", true);
                    return { kind: "released", text: data.optimized_output, savedToday: saved(h), ...cardProjection(data, h, true) };
                }
                if (!local || data.status !== "committed" || h.get("X-Tokemizer-Policy-Version") !== local.receipt.policy_version)
                    return { kind: "denied", reason: "unsupported" };
                const proof = local.receipt;
                if (h.get("X-Tokemizer-Draft-Copy-Version") !== proof.copy_version)
                    return { kind: "denied", reason: "unsupported" };
                const counts = { original_tokens: proof.input_tokens, privacy_normalized_tokens: proof.permitted_tokens,
                    redaction_count: proof.redaction_count, optimized_tokens: proof.delivered_tokens, token_savings: proof.permitted_tokens - proof.delivered_tokens };
                const card = cardProjection({
                    ...counts, optimized_output: local.text, preparation_receipt: {
                        schema_version: 1, draft_request_id: operationId, operation_id: operationId, source_version: proof.permitted_sha256,
                        policy_version: proof.policy_version, status: "optimized", reason: counts.token_savings ? "reduced" : "privacy_normalized",
                        representation: proof.redaction_count ? "redacted" : "original",
                        input_tokens: counts.original_tokens, permitted_tokens: counts.privacy_normalized_tokens,
                        delivered_tokens: counts.optimized_tokens, saved_tokens: counts.token_savings, tokenizer: "cl100k_base", estimated: false,
                    },
                }, h, true);
                return { kind: "released", text: local.text, savedToday: saved(h), ...card };
            }
            catch (e) {
                const err = e instanceof AgentApiError ? e : new AgentApiError("error");
                const transient = !err.denied && ["offline", "timeout", "error", "local_limit_changed"].includes(err.reason);
                return { kind: transient ? "failed" : "denied", reason: err.reason };
            }
        },
    };
}
export async function makeLocalRelease(source, candidate, access) {
    return { text: candidate.optimized_output,
        receipt: await localReceipt(source, candidate, localLogProfile, access.policyVersion, access.copyVersion) };
}
