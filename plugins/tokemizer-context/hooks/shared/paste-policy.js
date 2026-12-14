import profile from "./paste-log-profile.js";
import { hasDiagnostics } from "./paste-layout.js";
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
const credential = /\b((?:(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret)[ \t]*[:=][ \t]*|authorization[ \t]*[:=][ \t]*(?:basic|bearer)[ \t]+))([^\s"'<>[\]{},;\x60()]+)/gi;
const token = /(?<![\p{L}\p{N}_-])(?:sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|AIza[A-Za-z0-9_-]{30,}|xox[baprs]-[A-Za-z0-9-]{20,})(?![\p{L}\p{N}_-])/gu;
// Match Python's Unicode word boundaries even when punctuation adjoins non-ASCII text.
const email = /(?:(?<![\p{L}\p{N}_])[a-z0-9_]|(?<=[\p{L}\p{N}_])[.%+-])[a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}(?![\p{L}\p{N}_])/giu;
const sensitiveField = /(?:password|passwd|pwd|api[ _-]?key|(?:access|refresh)[ _-]?token|client[ _-]?secret|authorization|address|عنوان)/i;
const longNumber = /\p{Nd}(?:[\s().+-]*\p{Nd}){6}/u;
const logDate = new RegExp(profile.log_date, "gm");
function numericRisk(raw) {
    if (!longNumber.test(raw))
        return false;
    if (!longNumber.test(raw.replace(logDate, "#")))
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
export function redactPaste(raw, policy, issuedIds) {
    const active = (key) => policy.enabled.includes(key);
    const structured = /["{}]/.test(raw) || /^\s*\[/.test(raw) && /\]\s*$/.test(raw);
    // Decoded JSON strings, ambiguous numerical evidence and language-specific labels
    // need the server's structural, Luhn and contextual checks.
    if (/[İıſK\u001c-\u001f\u0085]/.test(raw) || structured && (/\\/.test(raw) || sensitiveField.test(raw))
        || /<\/|(?:token\b["']?\s*[:=]|secret(?:[ _-]?key)?["']?\s*[:=]|private[ _-]?key|connection[ _-]?string|(?:database|db|redis|private|internal)[ _-]?url|aws[ _-]?(?:access|secret)|account[ _-]?key|shared[ _-]?access|app[ _-]?key|client[ _-]?key|:\/\/|AKIA|ASIA|eyJ)/i.test(raw)
        || active("organization") && /company|organi[sz]ation|employer|vendor/i.test(raw)
        || active("ip_address") && /(?:\d+\.){3}\d+|::|(?:[\da-f]{1,4}:){7}/i.test(raw)
        || active("credential_token") && /(?:server|data source|host)\s*=[^;\n]+;/i.test(raw)
        || /cookie|sess(?:ion)?id|connect\.sid|_(?:password|passwd|pwd)|authorization\s*[:=]\s*(?:token|apikey)\s/i.test(raw)
        || raw.includes("\n") && raw.includes(",") && /name|password|passwd|pwd|key|token|secret|phone|mobile/i.test(raw)
        || active("person_name") && /(?:contact|name|customer|client|user|operator|reported\s*by|assigned\s*to)["']?[ \t]*[:=#-]/i.test(raw)
        || active("street_address") && /address/i.test(raw)
        || policy.enabled.some(key => key.startsWith("arabic_")) && /(?:هوية|جواز|إقامة|المدني|اسم|العميل|المستخدم|الاتصال|أبلغ|المسند|عنوان)/.test(raw))
        return;
    let text = raw, count = 0;
    const aliases = new Map();
    const next = new Map();
    const reserved = new Set(raw.match(/\b(?:E|TEL|ID)\d+\b/g));
    const alias = (prefix, value) => {
        const key = prefix + ":" + value.toLowerCase();
        if (!aliases.has(key)) {
            let n = next.get(prefix) ?? 1;
            while (reserved.has(prefix + n))
                n++;
            aliases.set(key, prefix + n);
            next.set(prefix, n + 1);
        }
        return aliases.get(key);
    };
    if (active("credential_assignment") && sensitiveField.test(text)) {
        if (structured || /['\x60]/.test(text) || /[^\x00-\x7f]/.test(text))
            return;
        text = text.replace(credential, (whole, label, secret) => {
            if (secret === "*" || !/^authorization/i.test(label) && /^(must|should|required|optional|none|null|true|false)$/i.test(secret))
                return whole;
            count++;
            return label + "*";
        });
    }
    if (active("credential_token"))
        text = text.replace(token, () => { count++; return "*"; });
    if (active("phone_number") && !structured) {
        text = text.replace(/^((?:(?:INFO|WARN|ERROR) )?(?:phone|mobile|tel|fax)[ \t]*[:=][ \t]*)(?:\+?[0-9]{9,12}|[0-9]{8})[ \t]*$/gim, (value, label) => { count++; return label + alias("TEL", value.replace(/\D/g, "")) + value.slice(value.trimEnd().length); });
    }
    if ((active("credit_card_number") || active("phone_number")) && numericRisk(text))
        return;
    if (active("email_address") && text.includes("@")) {
        text = text.replace(email, value => { count++; return alias("E", value); });
        if (text.replace(/^  @[0-9]+ /gm, "").includes("@"))
            return;
    }
    if (active("id_number")) {
        text = text.replace(/(?<![\p{L}\p{N}_])((?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)[ \t]*[:#=][ \t]*)([\p{L}\p{N}_]+(?:[.-][\p{L}\p{N}_]+)*)/giu, (value, label, identity) => {
            if (issuedIds.has(identity))
                return value;
            count++;
            const id = alias("ID", identity);
            issuedIds.add(id);
            return label + id;
        });
        for (const match of text.matchAll(/(?:employee[ _-]*id|passport|national[ _-]*id|ssn|social[ _-]*security[ _-]*number)(?:[ \t]*[:#=][ \t]*(ID\d+)(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}_]))?/giu)) {
            if (!issuedIds.has(match[1]))
                return;
        }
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
        if (text.length > 32768)
            return;
    }
    if (count && (structured || !text.trim() || text.includes(raw) || count > Array.from(raw).length))
        return;
    return { text, count };
}
// Keep contextual defaults, protected syntax, ambiguous target definitions and chains server-side.
export function canonicalPaste(text, policy) {
    if (!policy.canonical.length)
        return text;
    const lower = text.toLowerCase();
    if (!policy.canonical.some(([source]) => lower.includes(source.toLowerCase())))
        return text;
    if (hasDiagnostics(text, 1) || /[^\p{L}\p{N} .,!?;\r\n-]|[.-][\p{L}\p{N}]/u.test(text)
        || /\b(?:return|header|parameter|argument|property|attribute|key|field|identifier|define|meaning|spell|quote)\b/i.test(text)
        || policy.custom.some(([, , , replacement]) => text.includes(replacement)))
        return;
    const targets = new Map(policy.canonical.map(([key, value]) => [key.toLowerCase(), value]));
    if (targets.size !== policy.canonical.length)
        return;
    const keys = [...targets.keys()].sort((a, b) => b.length - a.length);
    // Validated literal phrases contain no metacharacters. Match longest first, once.
    const pattern = new RegExp("(?<![\\p{L}\\p{N}_])(?:" + keys.join("|") + ")(?![\\p{L}\\p{N}_])", "giu");
    // Protect an existing target that contains a source phrase. "AI" inside "explain" is not a target.
    if (policy.canonical.some(([, target]) => lower.includes(target.toLowerCase()) && target.search(pattern) >= 0))
        return;
    const result = text.replace(pattern, key => targets.get(key.toLowerCase()) ?? key);
    if (result.search(pattern) >= 0)
        return;
    return result;
}
