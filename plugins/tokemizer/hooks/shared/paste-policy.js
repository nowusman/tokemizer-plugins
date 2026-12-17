import profile from "./paste-log-profile.js";
import { fitsPaste } from "./agent-file.js";
import { timestamp } from "./paste-layout.js";
// The server sends only reviewed stock rule IDs, fixed customer fields and explicit spellings.
// Uncertain matches stay with the full server policy. No downloaded pattern is executed.
const rules = new Set(["credential_assignment", "credential_token", "email_address", "phone_number",
    "credit_card_number", "id_number", "person_name", "street_address", "arabic_id_number",
    "arabic_person_name", "arabic_street_address", "organization", "ip_address"]);
export function pastePolicy(data) {
    const p = data;
    if (!Array.isArray(p?.enabled) || !p.enabled.every(key => rules.has(key)) ||
        !Array.isArray(p.custom) || p.custom.length > 32 || !p.custom.every(row => Array.isArray(row) && row.length === 4 && typeof row[0] === "string" && /^[\p{L}\p{N}_ :#-]{1,80}$/u.test(row[0])
        && Number.isInteger(row[1]) && row[1] >= 0 && row[1] <= 32 && (row[1] === 0
        ? row[2] === "literal" : ["digit", "decimal", "upper"].includes(row[2]))
        && typeof row[3] === "string" && /^[\p{L}\p{N}_ *#:\[\]-]{1,64}$/u.test(row[3])) ||
        !Array.isArray(p.canonical) || p.canonical.length > 128 || !p.canonical.every(row => Array.isArray(row) && row.length === 2 && row.every(word => typeof word === "string" && /^[\p{L}\p{N}][\p{L}\p{N} ]{0,95}$/u.test(word))))
        return;
    return p;
}
const credential = /\b((?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret)[ \t]*[:=][ \t]*|authorization[ \t]*[:=][ \t]*(?:(?:basic|bearer)[ \t]+)?)(\S*)/gi;
const token = /(?<![\p{L}\p{N}_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})(?![\p{L}\p{N}_-])/gu;
// Start once per possible address. Keep punctuation before the first word boundary.
const email = /(?<![\p{L}\p{N}_.%+-])([.%+-]*)([a-z0-9_][a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,})(?![\p{L}\p{N}_])/giu;
const aliasToken = /(?<![\p{L}\p{N}_])(?:E|TEL|ID)[1-9]\d*(?![\p{L}\p{N}_])/gu;
const sensitiveField = /(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret|authorization|address|عنوان)/i;
// JSON scalar replacements need type-aware quoting, including arrays embedded in prose.
// A bracketed log timestamp is not an array.
const jsonSyntax = /["{}]|\[\s*(?:\[|-?\d+(?=[.,\seE\]])|(?:true|false|null)\b)/;
const longNumber = /\p{Nd}(?:[\s().+-]*\p{Nd}){6}/u;
const logStamp = new RegExp("^(?:  )?" + timestamp + "(?=[ \\t]|\\r?$)", "gm");
const tableStamp = /^(?:time on \d{4}-\d\d-\d\d| ?\d\d:\d\d:\d\d(?:[.,]\d{1,6})?(?:Z|[+-]\d\d:\d\d)?)(?=\t|\r?$)/gm;
function numericRisk(raw, table) {
    if (!longNumber.test(raw))
        return false;
    // A timestamp can join fractional seconds to a UTC offset. Never exempt long digit runs.
    const numbers = raw.replace(logStamp, stamp => /\d{7}/.test(stamp) ? stamp : "#");
    // Only generated tables have known cell boundaries. Source text always gets the full check.
    if (!longNumber.test(table ? numbers.replace(tableStamp, "#").replace(/[\t\r\n]/g, "#") : numbers))
        return false;
    if (!/^\s*[\[{]/.test(raw))
        return true;
    try {
        JSON.parse(raw);
    }
    catch {
        return true;
    }
    // JSON decimals and exponents are never card or phone numbers. Preserve long integers and strings for review.
    const fields = raw.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g, value => value.startsWith('"') || !/[.eE]/.test(value) ? value : "#");
    return longNumber.test(fields);
}
export function redactPaste(raw, policy, issuedIds, table = false) {
    const active = (key) => policy.enabled.includes(key);
    const structured = jsonSyntax.test(raw) || /^\s*\[/.test(raw) && /\]\s*$/.test(raw);
    // Decoded JSON strings, ambiguous numerical evidence and language-specific labels
    // need the server's structural, Luhn and contextual checks.
    if (/[İıſK\u001c-\u001f\u0085]|\\u[0-9a-fA-F]{4}/.test(raw) || structured && (/\\/.test(raw) || sensitiveField.test(raw))
        || /<\/|(?:token\b["']?\s*[:=]|secret(?:[ _-]?key)?["']?\s*[:=]|private[ _-]?key|connection[ _-]?string|(?:database|db|redis|private|internal)[ _-]?url|aws[ _-]?(?:access|secret)|account[ _-]?key|shared[ _-]?access|app[ _-]?key|client[ _-]?key|:\/\/|AKIA|ASIA|eyJ)/i.test(raw)
        || active("organization") && /company|organi[sz]ation|employer|vendor/i.test(raw)
        || active("id_number") && structured && /"employees?"\s*:/i.test(raw)
        || /\binsert\s+into\b/i.test(raw)
        || active("ip_address") && /(?<!\p{Nd})(?:\p{Nd}+\.){3}\p{Nd}+|::|(?:[\da-f]{1,4}:){7}/iu.test(raw)
        || active("credential_token") && raw.includes(";") && /(?:server|data source|host)\s*=/i.test(raw)
        || /cookie|sess(?:ion)?id|connect\.sid|_(?:password|passwd|pwd)|authorization\s*[:=]\s*(?:token|apikey)\s/i.test(raw)
        || raw.includes("\n") && raw.includes(",") && /name|password|passwd|pwd|key|token|secret|phone|mobile|authorization|callback|fax|tel\b/i.test(raw)
        || active("person_name") && /(?:contact|name|customer|client|user|operator|reported\s*by|assigned\s*to)["']?\s*[:=#-]/i.test(raw)
        || active("street_address") && /address/i.test(raw)
        || policy.enabled.some(key => key.startsWith("arabic_")) && /(?:هوية|جواز|إقامة|المدني|اسم|العميل|المستخدم|الاتصال|أبلغ|المسند|عنوان)/.test(raw))
        return;
    let text = raw, count = 0;
    const aliases = new Map();
    const next = new Map();
    const reserved = new Set(raw.match(aliasToken));
    if (policy.canonical.length) {
        // The server reserves the customer's source, target and mask names before assigning aliases.
        const literals = [...policy.canonical.flat(), ...policy.custom.map(rule => rule[3])].join(" ").toUpperCase();
        for (const value of literals.match(aliasToken) ?? [])
            reserved.add(value);
    }
    const alias = (prefix, value) => {
        // Compare caseless identities including expanded forms such as ß and SS.
        const key = prefix + ":" + value.toLowerCase().toUpperCase();
        if (!aliases.has(key)) {
            let n = next.get(prefix) ?? 1;
            while (reserved.has(prefix + n))
                n++;
            aliases.set(key, prefix + n);
            next.set(prefix, n + 1);
        }
        return aliases.get(key);
    };
    if (active("credential_token"))
        text = text.replace(token, () => { count++; return "*"; });
    if (active("credential_assignment") && sensitiveField.test(text)) {
        if (structured || /['\x60]/.test(text) || /[^\x00-\x7f]/.test(text))
            return;
        let ambiguous = false;
        text = text.replace(credential, (whole, label, secret) => {
            if (!secret || /[<>[\]{},;()]/.test(secret) || /^authorization/i.test(label) && !/(?:basic|bearer)[ \t]+$/i.test(label)) {
                ambiguous = true;
                return whole;
            }
            if (secret === "*" || !/^authorization/i.test(label) && /^(must|should|required|optional|none|null|true|false)$/i.test(secret))
                return whole;
            count++;
            return label + "*";
        });
        if (ambiguous)
            return;
    }
    if (active("id_number")) {
        if (/\b(?:update|select|delete)\b/i.test(text) && /(?:employee[ _-]*id|passport|ssn|national[ _-]*id|social[ _-]*security[ _-]*number)\s*=/i.test(text))
            return;
        text = text.replace(/(?<![\p{L}\p{N}_])((?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)[ \t]*[:#=][ \t]*)([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*)/giu, (value, label, identity) => {
            if (identity === "0" || issuedIds.has(identity))
                return value;
            count++;
            const id = alias("ID", identity);
            issuedIds.add(id);
            return label + id;
        });
        for (const match of text.matchAll(/(?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)(?:[ \t]*[:#=][ \t]*(ID\d+|0)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_]))?/giu)) {
            if (match[1] !== "0" && !issuedIds.has(match[1]))
                return;
        }
    }
    if (active("phone_number") && !structured) {
        text = text.replace(/^((?:(?:INFO|WARN|ERROR) )?(?:phone|mobile|tel|fax)[ \t]*[:=][ \t]*)(?:\+?[0-9]{9,12}|[0-9]{8})[ \t]*$/gim, (value, label) => { count++; return label + alias("TEL", value.replace(/\D/g, "")) + value.slice(value.trimEnd().length); });
    }
    // Card detection precedes email on the server, even inside an address.
    if ((active("credit_card_number") || active("phone_number")) && numericRisk(text, table))
        return;
    if (active("email_address") && text.includes("@")) {
        text = text.replace(email, (_, prefix, value) => { count++; return prefix + alias("E", value); });
        if (text.replace(/^  @[0-9]+ /gm, "").includes("@"))
            return;
    }
    for (const [prefix, width, kind, replacement] of policy.custom) {
        if (!text.includes(prefix))
            continue;
        const field = kind === "upper" ? /^[A-Z]+/ : kind === "decimal" ? /^\p{Nd}+/u : /^[0-9]+/;
        let cursor = 0, result = "";
        for (let start = text.indexOf(prefix); start >= 0;) {
            const end = start + prefix.length;
            const suffix = width ? field.exec(text.slice(end, end + width * 2))?.[0] ?? "" : "";
            const matched = Array.from(suffix).slice(0, width);
            if (matched.length < width) {
                start = text.indexOf(prefix, start + 1);
                continue;
            }
            const next = end + matched.join("").length;
            if (text.slice(start, next) !== replacement)
                count++;
            result += text.slice(cursor, start) + replacement;
            cursor = next;
            start = text.indexOf(prefix, cursor);
        }
        text = result + text.slice(cursor);
        if (!fitsPaste(text, profile.hard_max_chars))
            return;
    }
    if (count && (structured || !text.trim() || text.includes(raw) || count > Array.from(raw).length))
        return;
    return { text, count };
}
// Same leftmost, longest match and alphanumeric boundaries as _map_custom.
export function canonicalPaste(text, policy) {
    if (!policy.canonical.length)
        return text;
    const lower = text.toLowerCase();
    if (!policy.canonical.some(([source]) => lower.includes(source.toLowerCase())))
        return text;
    if (lower.length !== text.length || text.includes("\\") || jsonSyntax.test(text))
        return;
    const targets = new Map(policy.canonical.map(([key, value]) => [key.toLowerCase(), value]));
    if (targets.size !== policy.canonical.length)
        return;
    // Existing targets shield embedded source terms. Masks override either spelling.
    const keys = new Set(targets.keys());
    for (const [, value] of policy.canonical)
        keys.add(value.toLowerCase());
    for (const [, , , mask] of policy.custom) {
        const key = mask.toLowerCase();
        if (!lower.includes(key))
            continue;
        keys.add(key);
        targets.delete(key);
    }
    // Only these three metacharacters are allowed in a validated literal mask.
    const phrases = [...keys].sort((a, b) => b.length - a.length).map(key => key.replace(/[[\]*]/g, "\\$&")).join("|");
    const pattern = new RegExp("(?<![\\p{L}\\p{N}])(?:" + phrases + ")(?![\\p{L}\\p{N}])", "gu");
    let result = "", cursor = 0;
    for (const match of lower.matchAll(pattern)) {
        const target = targets.get(match[0]);
        if (!target)
            continue;
        result += text.slice(cursor, match.index) + target;
        if (result.length > 2 * profile.hard_max_chars)
            return;
        cursor = match.index + match[0].length;
    }
    result += text.slice(cursor);
    if (fitsPaste(result, profile.hard_max_chars))
        return result;
}
