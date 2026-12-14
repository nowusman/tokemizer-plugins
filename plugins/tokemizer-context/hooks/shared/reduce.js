import profile from "./paste-log-profile.js";
import { LOCAL_LOG_HARD_MAX_CHARS } from "./contract.js";
import { loadLogTokenizer } from "./log-tokenizer.js";
import { compactJson, compilerDiagnostic, diagnostic, hasDiagnostics, layoutCandidates, literalTask, timestamp } from "./paste-layout.js";
import { canonicalPaste, pastePolicy, redactPaste } from "./paste-policy.js";
export async function warmPasteTokenizer() {
    await loadLogTokenizer();
}
export const localLogProfile = profile.id;
const stampOnly = new RegExp("^" + timestamp + "$");
const event = "(?:" + profile.severity + ") \\S.*";
const eventOnly = new RegExp("^" + event + "$");
const record = new RegExp("^(" + timestamp + ") (" + event + ")$");
const logHeading = new RegExp(`^(?:${profile.timestamp}|${profile.log_heading})? *$`, "i");
const repeat = /^(.+)  \(x([1-9][0-9]{0,8})\)$/;
// A conservative subset of the server's same-diagnostic layout. Keep the
// original line numbers even when another error interrupts the group.
function groupDiagnostics(lines) {
    if (lines.some(line => /^(?:\[same diagnostic|  @\d+ )/.test(line)))
        return;
    const locations = new Map();
    const rows = lines.map(line => compilerDiagnostic.exec(line));
    for (const [index, row] of rows.entries()) {
        if (!row)
            continue;
        const key = row[2] + row[3];
        const indexes = locations.get(key);
        if (indexes)
            indexes.push(index);
        else
            locations.set(key, [index]);
    }
    if (![...locations.values()].some(group => group.length > 1))
        return;
    return rows.flatMap((row, index) => {
        const group = row && locations.get(row[2] + row[3]);
        if (!row || !group || group.length < 2)
            return [lines[index]];
        return group[0] === index
            ? ["[same diagnostic" + row[2] + "]" + row[3], ...group.map(i => "  @" + i + " " + rows[i][1])]
            : [];
    });
}
function collapseRepeats(lines, eligible) {
    const grouped = [];
    for (let start = 0; start < lines.length;) {
        const line = lines[start];
        let end = start + 1;
        while (lines[end] === line)
            end++;
        if (end - start > 1 && eligible(line))
            grouped.push(`${line}  (x${end - start})`);
        else
            grouped.push(...lines.slice(start, end));
        start = end;
    }
    return grouped;
}
function groupRecords(records, heading) {
    const grouped = [];
    const body = heading === 1 ? 2 : 1;
    for (let start = 0; start < records.length;) {
        const key = records[start][heading];
        let end = start + 1;
        while (records[end]?.[heading] === key)
            end++;
        if (end === start + 1) {
            grouped.push(records[start][0]);
        }
        else {
            grouped.push(key);
            for (let i = start; i < end; i++)
                grouped.push("  " + records[i][body]);
        }
        start = end;
    }
    return collapseRepeats(grouped, line => line.startsWith("  "));
}
function preservesRecords(grouped, lines, bracketed) {
    let restored = 0;
    let heading = "";
    let byMessage = false;
    for (const line of grouped) {
        const isMessage = bracketed && eventOnly.test(line);
        if (isMessage || bracketed && stampOnly.test(line)) {
            heading = line;
            byMessage = isMessage;
        }
        else if (!bracketed || heading && line.startsWith("  ")) {
            const run = repeat.exec(line);
            const value = run ? run[1] : line;
            const restoredLine = !bracketed ? value : byMessage ? value.slice(2) + " " + heading : heading + " " + value.slice(2);
            for (let n = run ? Number(run[2]) : 1; n > 0; n--) {
                if (restoredLine !== lines[restored++])
                    return false;
            }
        }
        else {
            heading = "";
            if (line !== lines[restored++])
                return false;
        }
    }
    return restored === lines.length;
}
function localCandidates(raw) {
    if (literalTask.test(raw))
        return [];
    if (/^\s*(?:\{|\[\s*(?:["\[\{\d\]-]|true|false|null))/.test(raw)) {
        const json = compactJson(raw);
        if (json !== undefined)
            return json.length < raw.length ? [json] : [];
        if (!diagnostic.test(raw))
            return [];
    }
    const newline = raw.includes("\r\n") ? "\r\n" : "\n";
    const ending = raw.endsWith(newline) ? newline : "";
    const lines = (ending ? raw.slice(0, -ending.length) : raw).split(newline);
    if (lines.length < 2 || /\S[ \t]{2,}[$(+-]?\p{Nd}/u.test(raw) || lines.some(line => /[\r\n]/.test(line)))
        return [];
    const candidates = [];
    const consider = (grouped, bracketed) => {
        const text = grouped.join(newline) + ending;
        if (text.length < raw.length && preservesRecords(grouped, lines, bracketed))
            candidates.push(text);
    };
    const records = lines.map(line => line.includes("  ") ? null : record.exec(line));
    if (records.every(row => row !== null)) {
        consider(groupRecords(records, 1), true);
        if (records.some((r, i) => i > 0 && r[2] === records[i - 1][2] && r[1] !== records[i - 1][1])) {
            consider(groupRecords(records, 2), true);
        }
    }
    if (!raw.includes("  (x") && lines.every(line => logHeading.test(line) || diagnostic.test(line))) {
        consider(collapseRepeats(lines, line => diagnostic.test(line)), false);
    }
    if (!raw.includes("  (x") && /(?:: | - )(?:error|warning)\b/.test(raw)) {
        const grouped = groupDiagnostics(lines);
        if (grouped) {
            const text = grouped.join(newline) + ending;
            if (text.length < raw.length)
                candidates.push(text);
        }
    }
    for (const candidate of layoutCandidates(lines, newline, ending)) {
        if (candidate.length < raw.length)
            candidates.push(candidate);
    }
    return candidates;
}
export const withinPasteLimit = (value, limit) => Number.isInteger(limit) && limit >= 1 && limit <= LOCAL_LOG_HARD_MAX_CHARS
    && (value.length <= limit || value.length <= 2 * limit && Array.from(value).length <= limit);
export const localOutputCandidate = (text) => withinPasteLimit(text, LOCAL_LOG_HARD_MAX_CHARS) && text.includes("\n") && hasDiagnostics(text);
export async function prepareLocalPaste(raw, access, signal, draftPolicy = "context") {
    if (access.localProfile !== localLogProfile || !access.localMaxChars || !withinPasteLimit(raw, access.localMaxChars))
        return null;
    const policy = pastePolicy(access.localPolicy);
    if (!policy)
        return null;
    if (signal?.aborted || !raw.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\u2028\u2029]|\||<\/?protect|<<tzm:ccr:|~~~|\x60|\{"tokemizer_columns":/iu.test(raw))
        return null;
    if (raw.includes("[[") && (!/^\s*[\[{]/.test(raw) || compactJson(raw) === undefined))
        return null;
    if (/^(?:#!|---|\+\+\+ |diff --git |@@ |<\?xml|<!DOCTYPE|[ \t]*(?:import |from |def |class |\w+\s*=\s*["'[{]))/m.test(raw))
        return null;
    const exact = literalTask.test(raw)
        || /^[ \t]*(?:echo|printf|export|source|set|cd|[A-Z][a-z]+-[A-Z][A-Za-z]+)[ \t]+\S/m.test(raw)
        || /^[ \t]*(?:select|insert|update|delete|create|alter|drop)[ \t]+.+;[ \t]*$/im.test(raw)
        || /^\s*(?:%YAML[ \t]|[\w.-]+:[ \t]*\r?\n[ \t]+\S)/.test(raw);
    // Only an unsent Paste draft can return a mask-only version of exact text.
    if (exact && draftPolicy !== "strict_shrink")
        return null;
    const [header, row] = raw.trimStart().split(/\r?\n/, 2);
    if (row && [",", "\t", ";"].some(delimiter => header.includes(delimiter) && row.includes(delimiter)
        && header.split(delimiter).every(cell => /^"?[A-Za-z_][\p{L}\p{N}_ .-]*"?$/u.test(cell.trim()))))
        return null;
    const issuedIds = new Set();
    const masked = redactPaste(raw, policy, issuedIds);
    if (!masked || masked.text.length > LOCAL_LOG_HARD_MAX_CHARS * 2)
        return null;
    const { text: permitted, count: redactions } = masked;
    if (redactions && redactPaste(permitted, policy, issuedIds)?.text !== permitted)
        return null;
    const mapped = exact ? permitted : canonicalPaste(permitted, policy);
    if (mapped === undefined || mapped !== permitted && literalTask.test(permitted))
        return null;
    const candidates = new Set(exact ? [] : localCandidates(mapped));
    if (mapped !== permitted)
        candidates.add(mapped);
    if (!candidates.size && !redactions)
        return null;
    const { countTokens, setMergeCacheSize } = await loadLogTokenizer();
    if (signal?.aborted)
        return null;
    setMergeCacheSize(256);
    let output = permitted, original, normalized, best;
    try {
        original = countTokens(raw);
        normalized = redactions ? countTokens(permitted) : original;
        best = normalized;
        for (const candidate of candidates) {
            if (candidate.includes(raw) || redactPaste(candidate, policy, issuedIds)?.text !== candidate || canonicalPaste(candidate, policy) !== candidate)
                continue;
            const tokens = countTokens(candidate);
            if (tokens > 0 && tokens < Math.min(best, original)) {
                output = candidate;
                best = tokens;
            }
        }
    }
    finally {
        setMergeCacheSize(0);
    }
    if (signal?.aborted || output === raw || mapped !== permitted && output === permitted || !best || normalized > 32768 || redactions > 8192)
        return null;
    const result = {
        status: "optimized", optimized_output: output, original_tokens: original,
        optimized_tokens: best, privacy_normalized_tokens: normalized,
        token_savings: normalized - best, tokenizer: "cl100k_base", local: true,
        redaction_count: redactions, representation: redactions ? "redacted" : "original",
        canonical_applied: mapped !== permitted && output !== permitted,
        ...(redactions && { permitted_text: permitted }),
    };
    // Small compression gains still go to the server. Masking alone still requires a billed release.
    return !result.token_savings || result.token_savings * 100 >= normalized * profile.min_saving_percent ? result : null;
}
