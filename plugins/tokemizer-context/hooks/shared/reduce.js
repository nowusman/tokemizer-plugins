import profile from "./paste-log-profile.js";
import { fitsPaste } from "./agent-file.js";
import { LOCAL_LOG_HARD_MAX_CHARS, MAX_DRAFT_DELIVERED_TOKENS } from "./contract.js";
import { loadLogTokenizer } from "./log-tokenizer.js";
import { compactJson, compilerDiagnostic, diagnostic, hasDiagnostics, hasSections, layoutCandidates, literalTask, timestamp } from "./paste-layout.js";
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
    if (hasSections(lines) || lines.some(line => /^  @\d+ /.test(line)))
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
function groupRecords(lines, records, heading) {
    const grouped = [];
    const body = heading === 1 ? 2 : 1;
    for (let start = 0; start < records.length;) {
        const key = records[start]?.[heading];
        if (!key || records[start + 1]?.[heading] !== key) {
            grouped.push(lines[start++]);
            continue;
        }
        grouped.push(key);
        while (records[start]?.[heading] === key)
            grouped.push("  " + records[start++][body]);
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
function localCandidates(raw, proseTargets) {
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
    if (/\S[ \t]{2,}[$(+-]?\p{Nd}/u.test(raw) || lines.some(line => /[\r\n]/.test(line)))
        return [];
    const candidates = [];
    const consider = (grouped, bracketed) => {
        const text = grouped.join(newline) + ending;
        if (text.length < raw.length && preservesRecords(grouped, lines, bracketed))
            candidates.push(text);
    };
    const records = lines.map(line => line.includes("  ") ? null : record.exec(line));
    if (records.some((r, i) => r && r[1] === records[i - 1]?.[1])) {
        consider(groupRecords(lines, records, 1), true);
    }
    if (records.some((r, i) => r && r[2] === records[i - 1]?.[2] && r[1] !== records[i - 1]?.[1])) {
        consider(groupRecords(lines, records, 2), true);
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
    for (const candidate of layoutCandidates(lines, newline, ending, records, proseTargets)) {
        if (candidate.length < raw.length)
            candidates.push(candidate);
    }
    return candidates;
}
export const withinPasteLimit = (value, limit) => Number.isInteger(limit) && limit >= 1 && limit <= LOCAL_LOG_HARD_MAX_CHARS
    && fitsPaste(value, limit);
function diagnosticDisplay(text) {
    if (!text.includes("\x1b[") || /\r(?!\n)/.test(text))
        return text;
    const plain = text.replace(/\x1b\[[0-9;]*m/g, code => code.slice(2, -1).split(";").every(value => /^(?:0|1|2|22|[34][0-79]|9[0-7]|10[0-7])?$/.test(value)) ? "" : code);
    return !plain.includes("\x1b") && hasDiagnostics(plain) && !literalTask.test(plain) ? plain : text;
}
export function localOutputCandidate(text, capability) {
    if (!withinPasteLimit(text, LOCAL_LOG_HARD_MAX_CHARS) || !text.includes("\n"))
        return false;
    if (hasDiagnostics(text))
        return true;
    if (!capability?.endsWith("-shell-result"))
        return false;
    return diagnosticDisplay(text) !== text || (/^\s*[\[{]/.test(text) && compactJson(text) !== undefined);
}
export async function prepareLocalPaste(raw, access, signal, draftPolicy = "context") {
    if (access.localProfile !== localLogProfile || !access.localMaxChars || !withinPasteLimit(raw, access.localMaxChars))
        return null;
    const policy = pastePolicy(access.localPolicy);
    if (!policy)
        return null;
    const display = draftPolicy === "shell" ? diagnosticDisplay(raw) : raw;
    if (signal?.aborted || !display.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ud800-\udfff\u2028\u2029]|\||<\/?protect|<<tzm:ccr:|~~~|\x60|\{"tokemizer_columns":/iu.test(display))
        return null;
    if (display.includes("[[") && (!/^\s*[\[{]/.test(display) || compactJson(display) === undefined))
        return null;
    if (/^(?:#!|---|\+\+\+ |diff --git |@@ |<\?xml|<!DOCTYPE|[ \t]*(?:import |from |def |class |\w+\s*=\s*["'[{]))/m.test(display))
        return null;
    const exact = literalTask.test(display)
        || /\bwhat (?:does|do)\b/i.test(display) && /\bmean\b/i.test(display)
        || /^[ \t]*(?:echo|printf|export|source|set|cd|[A-Z][a-z]+-[A-Z][A-Za-z]+)[ \t]+\S/m.test(display)
        || /^[ \t]*(?:select|insert|update|delete|create|alter|drop)[ \t]+.+;[ \t]*$/im.test(display)
        || /^\s*(?:%YAML[ \t]|[\w.-]+:[ \t]*\r?\n[ \t]+\S)/.test(display);
    // An unsent Paste draft or command output can return a mask-only version of exact text. A prompt cannot.
    if (exact && draftPolicy === "context")
        return null;
    const [header, row] = display.trimStart().split(/\r?\n/, 2);
    if (row && [",", "\t", ";"].some(delimiter => header.includes(delimiter) && row.includes(delimiter)
        && header.split(delimiter).every(cell => /^"?[A-Za-z_][\p{L}\p{N}_ .-]*"?$/u.test(cell.trim()))))
        return null;
    const issuedIds = new Set();
    const masked = redactPaste(raw, policy, issuedIds);
    if (!masked || !fitsPaste(masked.text, LOCAL_LOG_HARD_MAX_CHARS))
        return null;
    // Match server ingress: mask first, apply customer spellings, then verify the permitted text.
    const permitted = canonicalPaste(masked.text, policy);
    if (permitted === undefined)
        return null;
    const canonical = permitted !== masked.text;
    const changed = permitted !== raw;
    if (canonical && (exact || !changed || permitted.includes(raw) || canonicalPaste(permitted, policy) !== permitted))
        return null;
    if (changed && (redactPaste(permitted, policy, issuedIds)?.text !== permitted || !exact && literalTask.test(permitted)))
        return null;
    const proseTargets = policy.custom.some(([, , , mask]) => permitted.includes(mask))
        ? undefined : policy.canonical.map(([, target]) => target);
    if (display !== raw && changed)
        return null;
    const candidates = new Set(exact ? [] : display !== raw ? [display] : localCandidates(permitted, proseTargets));
    if (!candidates.size && !changed)
        return null;
    const { countTokens, setMergeCacheSize } = await loadLogTokenizer();
    if (signal?.aborted)
        return null;
    setMergeCacheSize(256);
    let output = permitted, original, normalized, best;
    try {
        original = countTokens(raw);
        normalized = changed ? countTokens(permitted) : original;
        if (normalized > MAX_DRAFT_DELIVERED_TOKENS || canonical && normalized > new TextEncoder().encode(raw).length)
            return null;
        best = normalized;
        for (const candidate of candidates) {
            const table = !permitted.includes("\t") && (candidate.includes("\t") || /\ntime on \d{4}-\d\d-\d\d\r?\n/.test(candidate));
            if (candidate.includes(raw) || redactPaste(candidate, policy, issuedIds, table)?.text !== candidate || canonicalPaste(candidate, policy) !== candidate)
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
    if (signal?.aborted || output === raw || !best)
        return null;
    return {
        status: "optimized", optimized_output: output, original_tokens: original,
        optimized_tokens: best, privacy_normalized_tokens: normalized,
        token_savings: normalized - best, tokenizer: "cl100k_base", local: true,
        redaction_count: masked.count, representation: changed ? "redacted" : "original",
        canonical_applied: canonical,
        ...(changed && { permitted_text: permitted }),
    };
}
