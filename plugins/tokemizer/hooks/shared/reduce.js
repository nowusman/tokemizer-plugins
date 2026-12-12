import profile from "./paste-log-profile.js";
import { loadLogTokenizer } from "./log-tokenizer.js";
export const localLogProfile = profile.id;
export const sufficientLocalSaving = (result) => result.token_savings * 100 >= result.original_tokens * profile.min_saving_percent;
const stampOnly = new RegExp("^" + profile.timestamp + "$");
const record = new RegExp("^(" + profile.timestamp + ") ((?:" + profile.severity + ") \\S.*)$");
const possiblePii = new RegExp(profile.possible_pii, "i");
const unsupported = new RegExp(profile.unsupported, "i");
const repeat = /^  (\S.*)  \(x([0-9]+)\)$/;
export async function prepareLocalLog(raw, signal) {
    // Accepted logs are ASCII, so each eligible character is one UTF-8 byte.
    if (!raw || raw.length > profile.max_input_bytes || unsupported.test(raw) || possiblePii.test(raw))
        return null;
    const newline = raw.includes("\r\n") ? "\r\n" : "\n";
    const ending = raw.endsWith(newline) ? newline : "";
    const lines = (ending ? raw.slice(0, -ending.length) : raw).split(newline);
    if (lines.length < 2)
        return null;
    const records = [];
    for (const line of lines) {
        const match = record.exec(line);
        if (match?.[0] !== line || line.includes("  ") || line.includes("\x60"))
            return null;
        records.push(match);
    }
    const grouped = [];
    for (let start = 0; start < records.length;) {
        const stamp = records[start][1];
        let end = start + 1;
        while (records[end]?.[1] === stamp)
            end++;
        if (end === start + 1) {
            grouped.push(lines[start]);
        }
        else {
            grouped.push(stamp);
            // Sources never contain a double space, so a run of identical events is shown once.
            for (let i = start; i < end;) {
                let next = i + 1;
                while (next < end && records[next][2] === records[i][2])
                    next++;
                grouped.push("  " + records[i][2] + (next - i > 1 ? "  (x" + (next - i) + ")" : ""));
                i = next;
            }
        }
        start = end;
    }
    const candidate = grouped.join(newline) + ending;
    if (candidate.length >= raw.length || possiblePii.test(candidate))
        return null;
    let restored = 0;
    let stamp = "";
    for (const line of grouped) {
        if (stampOnly.test(line)) {
            stamp = line;
        }
        else if (stamp && line.startsWith("  ")) {
            const run = repeat.exec(line);
            for (let n = run ? Number(run[2]) : 1; n > 0; n--) {
                if (stamp + " " + (run ? run[1] : line.slice(2)) !== lines[restored++])
                    return null;
            }
        }
        else {
            stamp = "";
            if (line !== lines[restored++])
                return null;
        }
    }
    if (restored !== lines.length)
        return null;
    const { countTokens, setMergeCacheSize } = await loadLogTokenizer();
    if (signal?.aborted)
        return null;
    let original;
    let tokens;
    // Reuse pieces shared by the two counts and discard them before serving another draft.
    setMergeCacheSize(256);
    try {
        original = countTokens(raw);
        tokens = countTokens(candidate);
    }
    finally {
        setMergeCacheSize(0);
    }
    if (tokens < 1 || tokens > 32_768 || tokens >= original)
        return null;
    return {
        status: "optimized", optimized_output: candidate, original_tokens: original,
        optimized_tokens: tokens, privacy_normalized_tokens: original,
        token_savings: original - tokens, tokenizer: "cl100k_base", local: true,
    };
}
