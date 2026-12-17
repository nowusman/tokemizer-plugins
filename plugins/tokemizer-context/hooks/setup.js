import { AgentApiError, makeLocalRelease } from "./shared/api.js";
import { fitsPaste } from "./shared/agent-file.js";
import { contract, LOCAL_LOG_HARD_MAX_CHARS, MIN_AUTO_REMOTE_CHARS } from "./shared/contract.js";
import { classifyItem, commitFailure, decideDelivery } from "./shared/delivery.js";
import { localOutputCandidate, prepareLocalPaste, withinPasteLimit } from "./shared/reduce.js";
import { createToolRegistry } from "./shared/tools.js";
import { uid, sha, ORIGIN } from "./session.js";
import { clearBashRecovery, latestBashHandle, recoverBash } from "./recovery.js";
export const WINDOWS_PATH = /^(?:[a-z]:[/\\]|\\\\[^\\]|\/\/[^/])/iu;
export async function within(p, end) { let timer; try {
    return await Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(Error("Timed out")), Math.max(0, end - Date.now())); })]);
}
finally {
    clearTimeout(timer);
} }
export async function workspaceApproval(openSession, expires = Date.now() + 3000, includeUsage = false) {
    try {
        return await within((async () => {
            const s = await openSession(), key = await s.identity(), r = key ? await s.approvals.status(s.cwd) : null;
            return { signed_in: !!key, workspace: !r ? "off" : r.paused ? "paused" : "approved", strict: r?.strict ?? false, inputs: r?.inputs ?? [], credential_id: key || undefined, approval_generation: r ? JSON.stringify(r) : undefined,
                today_saved_tokens: includeUsage && key ? (await s.access(expires, undefined, true)).info.savedToday : null };
        })(), expires);
    }
    catch {
        return;
    }
}
export async function command(openSession, action, signal) { return (await openSession()).cmd(action, signal); }
export function registry(openSession) {
    return createToolRegistry({ status: async () => (await openSession()).status(), controls: { signIn: s => command(openSession, "login", s), requestApproval: s => command(openSession, "on", s), pause: async (s) => { const result = await command(openSession, "off", s); clearBashRecovery(); return result; }, revoke: async (s) => { const result = await command(openSession, "revoke", s); clearBashRecovery(); return result; } },
        expand: async (args, signal) => {
            const s = await openSession();
            if (!(await s.approvals.isAllowed(s.cwd, "recovery")))
                throw Error("Workspace recovery is not approved.");
            const latest = typeof args.handle === "string" && /^latest-bash-(stdout|stderr|error)$/u.exec(args.handle);
            const handle = latest ? latestBashHandle(await s.sessionId(), await s.identity(), s.cwd, latest[1], Date.now()) : args.handle;
            if (latest && !handle)
                throw Error("Tokemizer recovery unavailable.");
            if (typeof handle === "string" && handle.startsWith("cc:"))
                return recoverBash(handle, args, Date.now, async (ref) => {
                    const current = async () => {
                        const approval = await s.approvals.status(s.cwd);
                        return !signal?.aborted &&
                            ref.cwd === s.cwd && ref.session === await s.sessionId() && ref.key === await s.identity() &&
                            !!approval && !approval.paused && approval.inputs.includes("recovery") && JSON.stringify(approval) === ref.approval;
                    };
                    if (!await current())
                        return false;
                    const { info } = await s.access(Date.now() + 3000, "claude-code-bash", true);
                    return info.policyVersion === ref.policy && (ref.profile === undefined || info.localProfile === ref.profile) && await current();
                });
            const { key, grant } = await s.access(Date.now() + 3000, "expand-context");
            signal?.throwIfAborted();
            const res = await s.io.fetch(ORIGIN + "/api/mcp/agent/native-tools/expand_context", { method: "POST", headers: { ...grant.headers, "Content-Type": "application/json", "X-Tokemizer-Client": `claude-code/${contract.version}` }, body: JSON.stringify(args), signal });
            if (!res.ok || !await s.approvals.isAllowed(s.cwd, "recovery") || await s.identity() !== key)
                throw Error("Tokemizer recovery unavailable.");
            signal?.throwIfAborted();
            return (await res.json()).content;
        } });
}
const skip = new Map();
export async function prepareItem(openSession, { input, text, signal, approval, file, expires, capability, callId, operationId = uid(), explicit = false, maximum = false, onDenied = () => { }, retry = {} }) {
    const strict = !!approval?.strict;
    let original = true, outcome = { kind: "not_attempted" }, why = "error", active = true;
    let recovery;
    const canTryLocal = !maximum && !file && (input === "output" ? localOutputCandidate(text) :
        (input === "prompt" || explicit) && withinPasteLimit(text, LOCAL_LOG_HARD_MAX_CHARS));
    const chars = Array.from(text).length;
    let item = explicit ? (fitsPaste(text) ? "eligible" : "too_large")
        : classifyItem({ inScope: true, chars, bytes: new TextEncoder().encode(text).length, qualifiesBelowGate: input === "prompt" || canTryLocal });
    const decision = () => {
        const d = decideDelivery(item, strict, outcome);
        return d.kind === "deliver" ? { text: d.text, original, saved: retry.saved || 0, input: retry.input || 0,
            output: retry.output, redactions: retry.redactions, copy: retry.copy, key: retry.key, recovery } : d.kind === "pass" && (!explicit || outcome.kind === "no_reduction" && outcome.originalPermitted)
            ? { text, original: true, unchanged: true, copy: retry.copy, key: retry.key, saved: 0 } : { reason: why, original: false };
    };
    const live = () => active && !signal.aborted && Date.now() < expires;
    async function work(allowLocal = true) {
        if (!live() || !text.trim() || item === "too_large" || item === "below_gate")
            return;
        const s = await openSession(), key = await s.identity();
        if (!key) {
            why = "signed_out";
            return;
        }
        if (approval && key !== approval.credential_id)
            return;
        const sid = callId ? await s.sessionId() : undefined;
        if (sid)
            operationId = await sha(JSON.stringify(["claude-code", sid, callId]));
        async function current() {
            if (!live() || await s.identity() !== key)
                return false;
            if (explicit)
                return live();
            const record = await s.approvals.status(s.cwd);
            return live() && !!record && !record.paused && record.inputs.includes(input) &&
                JSON.stringify(record) === approval?.approval_generation;
        }
        if (!await current())
            return;
        if (file !== undefined && !await s.verifySource(file, text, input !== "skill", current)) {
            item = "out_of_scope";
            return;
        }
        const cache = key + ":" + capability;
        if (!explicit && (skip.get(cache) ?? 0) > Date.now())
            return;
        const { api, info } = await s.access(expires, capability, explicit || canTryLocal, signal);
        if (!await current())
            return;
        if (retry.key && retry.key !== key) {
            retry.invalid = true;
            return;
        }
        retry.key = key;
        retry.copy = info.copyVersion;
        const planned = retry.sealed;
        let release;
        if (planned) {
            original = planned.originalAvailable;
            outcome = { kind: "discarded", originalAvailable: original };
            if (!original)
                onDenied();
            release = { sealed: planned };
        }
        else {
            const candidate = !retry.local && allowLocal && canTryLocal ? await prepareLocalPaste(text, info, signal, explicit ? "strict_shrink" : "context") : null;
            if (retry.local || candidate) {
                original = retry.local ? retry.local.receipt.input_sha256 === retry.local.receipt.permitted_sha256 : candidate.representation === "original";
                if (!original) {
                    onDenied();
                    outcome = { kind: "discarded", originalAvailable: false };
                }
                release = { local: retry.local ?? await makeLocalRelease(text, candidate, info) };
                retry.saved = release.local.receipt.permitted_tokens - release.local.receipt.delivered_tokens;
                retry.input = release.local.receipt.input_tokens;
                if (explicit)
                    retry.local = release.local;
            }
            else {
                if (input === "output" && chars < MIN_AUTO_REMOTE_CHARS) {
                    item = "below_gate";
                    why = "no_reduction";
                    return;
                }
                if (!await current())
                    return;
                const lang = input === "read" && (file?.endsWith(".tsx") ? "tsx" : file?.endsWith(".ts") ? "typescript" : file?.endsWith(".py") ? "python" : undefined);
                const p = await api.prepare({ text, capability, operationId, deadlineAt: expires, signal, ...(explicit ? { policy: "strict_shrink", maximum } : {}), ...(lang ? { representation: "outline", language: lang } : {}) });
                if (p.kind !== "sealed") {
                    why = p.kind === "blocked" && p.reason === "error" || p.kind === "no_reduction" && !p.originalPermitted ? "redacted" : p.reason ?? "no_reduction";
                    if (explicit && p.kind === "no_reduction" && p.originalPermitted && p.cardResult?.copy_version)
                        retry.copy = p.cardResult.copy_version;
                    if (!explicit && ["quota", "signed_out", "paused"].includes(why))
                        skip.set(cache, Date.now() + 300000);
                    outcome = p.kind === "no_reduction" ? { kind: "no_reduction", originalPermitted: p.originalPermitted } : p.kind === "blocked" ? { kind: "blocked" } : { kind: "prepare_failed" };
                    if (p.kind === "blocked" || p.kind === "no_reduction" && !p.originalPermitted) {
                        original = false;
                        onDenied();
                    }
                    return;
                }
                original = p.originalAvailable;
                if (!original)
                    onDenied();
                retry.sealed = p;
                retry.saved = p.savedTokens;
                retry.input = p.inputTokens;
                release = { sealed: p };
            }
        }
        outcome = { kind: "discarded", originalAvailable: original };
        if (!await current())
            return;
        // Recovery is only for unmasked sources and must revalidate the same profile.
        const profile = release.local?.receipt.profile;
        const exactAuthorized = release.sealed?.policyVersion === info.policyVersion || (!!profile && profile === info.localProfile);
        const recoveryBefore = (!explicit && input === "output" && sid && original && exactAuthorized && approval?.inputs.includes("recovery")) ? await s.approvals.status(s.cwd) : null;
        const body = { ...release, capability, deadlineAt: expires, signal };
        let r = await api.commit(operationId, body);
        if (!explicit && r.kind === "failed" && r.reason !== "local_limit_changed" && await current())
            r = await api.commit(operationId, body);
        if (r.kind !== "released" && ["local_limit_changed", "local_policy_changed"].includes(r.reason) && release.local && await current()) {
            delete retry.local;
            if (r.reason === "local_policy_changed")
                onDenied();
            if (input === "output" && chars < MIN_AUTO_REMOTE_CHARS) {
                outcome = { kind: "blocked" };
                return;
            }
            outcome = { kind: "not_attempted" };
            return work(false);
        }
        if (r.kind !== "released") {
            why = r.reason;
            if (!explicit && ["quota", "signed_out", "paused"].includes(why))
                skip.set(cache, Date.now() + 300000);
            if (r.kind === "denied" && !["quota", "signed_out", "paused"].includes(why))
                retry.invalid = true;
            outcome = commitFailure(r, original);
            if (outcome.failure === "denied")
                onDenied();
            return;
        }
        if (await current()) {
            if (recoveryBefore && !recoveryBefore.paused && recoveryBefore.inputs.includes("recovery") &&
                JSON.stringify(await s.approvals.status(s.cwd)) === JSON.stringify(recoveryBefore) && await current()) {
                recovery = { cwd: s.cwd, key, session: sid, approval: JSON.stringify(recoveryBefore), policy: info.policyVersion, profile };
            }
            if (!live())
                return;
            if (explicit && r.cardResult?.copy_version)
                retry.copy = r.cardResult.copy_version;
            if (explicit && typeof r.cardResult?.optimized_tokens === "number")
                retry.output = r.cardResult.optimized_tokens;
            if (explicit && typeof r.cardResult?.redaction_count === "number")
                retry.redactions = r.cardResult.redaction_count;
            s.recordDelivery(key);
            outcome = { kind: "released", text: r.text };
        }
    }
    try {
        await within(work(), expires);
    }
    catch (error) {
        if (error instanceof AgentApiError) {
            why = error.reason;
            if (error.denied)
                onDenied();
        }
        else if (Date.now() >= expires && !signal.aborted)
            why = "timeout";
    }
    finally {
        active = false;
    }
    return decision();
}
export async function checkCopy(openSession, key, copy, capability, signal) {
    const s = await openSession();
    if (!key || !copy || signal.aborted)
        return false;
    const current = await s.identity();
    if (!current)
        throw new AgentApiError("signed_out");
    if (current !== key)
        return false;
    const a = await s.access(Date.now() + 8000, capability, true, signal);
    return a.key === key && a.info.copyVersion === copy && !signal.aborted;
}
