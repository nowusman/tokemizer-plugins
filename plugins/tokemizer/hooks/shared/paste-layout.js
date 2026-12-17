import profile from "./paste-log-profile.js";
import { compactProse, literalProse } from "./paste-prose.js";
const stack = new RegExp(profile.stack_frame);
export const timestamp = "(?:" + profile.timestamp + "|" + profile.iso_timestamp + "|\\[" + profile.iso_timestamp + "\\])";
export const diagnostic = new RegExp("^(?:" + timestamp + " )?(?:" + profile.plain_severity + ")", "i");
export const compilerDiagnostic = /^((?:[A-Za-z]:)?[\w./\\+-]+\.[a-zA-Z0-9]+(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\)))(: | - )((?:error|warning)\b[^\[\]]+)$/;
const structured = /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}T\S+ |(?:[\w.-]+=\S+ ){2}|(?:[A-Za-z]:)?[./\\][\w./\\-]+:\d+: )/;
const reserved = /^(?:\[(?:Next \d+ lines repeat|Lines [\d,]+\]|Prefix\]|Paragraph repeated|same diagnostic|Directory \$D\])|time on \d{4}-\d\d-\d\d(?:\t|$))/;
const paragraph = /^[\p{L}][\p{L}\p{M}\p{N} ,;.!?،。！？؟\r\n-]{38,}[.!?。！？؟]$/u;
const heading = /^ *(?:(?:system|developer|user|assistant|tool|function):|#{1,6} |\p{L}[\p{L} -]*:$)/iu;
const plainLine = /^(?=[-*] |\d+\) |[\p{L}\p{M}\p{N} .-]+: |.+[.!?。！？؟]$)(?:[-*] |\d+\) )?[\p{L}\p{N}][\p{L}\p{M}\p{N} .,;:!?%$’'،。！？؟-]*$/u;
export const literalTask = new RegExp([
    profile.literal_task, profile.literal_instruction, profile.literal_log, reserved.source, ...literalProse.map(rule => rule.source),
].join("|"), "im");
export function hasSections(lines) {
    return lines.some((line, i) => i > 0 && heading.test(line));
}
// Short automatic shell output should not start a session for an ordinary command result.
export function hasDiagnostics(text, minimum = 2) {
    for (const line of text.split(/\r?\n/)) {
        if (diagnostic.test(line) || stack.test(line) || structured.test(line) || compilerDiagnostic.test(line)) {
            if (--minimum === 0)
                return true;
        }
    }
    return false;
}
export function compactJson(raw) {
    try {
        JSON.parse(raw);
    }
    catch {
        return;
    }
    // Never round-trip through JS numbers or objects. Preserve duplicate keys, escapes and number spellings.
    return raw.replace(/"(?:[^"\\]|\\.)*"|[ \t\r\n]+/g, part => part[0] === '"' ? part : "");
}
function blocks(lines, eligible) {
    const output = [];
    const boundary = lines.map(line => heading.test(line));
    for (let i = 0; i < lines.length;) {
        let best = 0, repeats = 0;
        let hasContent = false;
        for (let width = 1; width <= 128 && i + width * 2 <= lines.length; width++) {
            if (boundary[i + width - 1])
                break;
            hasContent ||= eligible[i + width - 1];
            if (!hasContent || lines[i] !== lines[i + width])
                continue;
            let n = width;
            while (lines[i + n] === lines[i + n % width])
                n++;
            const times = Math.floor(n / width);
            if ((times - 1) * width > (repeats - 1) * best) {
                best = width;
                repeats = times;
                // After two full search windows a longer period cannot extend the run.
                if (i + n === lines.length || n >= 256)
                    break;
            }
        }
        // Existing counts are literal only inside a multi-line block.
        if (best < 2 && lines[i].includes("  (x"))
            return [];
        if (!best)
            output.push(lines[i++]);
        else {
            if (best === 1)
                output.push(lines[i] + "  (x" + repeats + ")");
            else
                output.push("[Next " + best + " lines repeat " + repeats + " times]", ...lines.slice(i, i + best));
            i += best * repeats;
        }
    }
    return output;
}
function positions(lines, log) {
    const occurrences = new Map();
    lines.forEach((line, i) => {
        if (!log[i])
            return;
        if (!occurrences.has(line))
            occurrences.set(line, []);
        occurrences.get(line).push(i + 1);
    });
    return lines.flatMap((line, i) => {
        const rows = occurrences.get(line);
        if (!rows || rows.length < 2 || line.trimEnd() !== line || rows[rows.length - 1] - rows[0] === rows.length - 1)
            return [line];
        return rows[0] === i + 1 ? ["[Lines " + rows.join(",") + "] " + line] : [];
    });
}
// Use the server's log event and INFO/DEBUG field tables. Keep the exact zone,
// precision, message and field order. A non-record always ends the run.
function tableRow(line, record, mixed) {
    const stamp = record?.[1], event = record?.[2] ?? line;
    const dated = stamp && stamp[0] !== "[";
    if (mixed && !dated)
        return;
    if (!mixed && (!/^(INFO|DEBUG) /.test(event) || /  |["'{}]/.test(event) || !dated && !event.includes("=")))
        return;
    const keys = [], values = [];
    if (dated) {
        keys.push("time on " + stamp.slice(0, 10));
        // A leading space belongs to the cell. Otherwise the separator was T.
        values.push(stamp.slice(stamp[10] === "T" ? 11 : 10));
        if (mixed)
            return { message: "", header: keys[0] + "\tlog event", cells: values[0] + "\t" + event };
    }
    else if (stamp) {
        keys.push("timestamp");
        values.push(stamp);
    }
    const words = event.split(" ");
    const first = words.findIndex(word => word.includes("="));
    const fields = first < 0 ? [] : words.splice(first);
    if (!stamp && fields.length < 2)
        return;
    for (const field of fields) {
        const pair = /^([A-Za-z_][\w.-]*)=([\w./:+%-]+)$/.exec(field);
        if (!pair || pair[1] === "timestamp")
            return;
        keys.push(pair[1]);
        values.push(pair[2]);
    }
    if (new Set(keys).size !== keys.length)
        return;
    return { message: words.join(" "), header: keys.join("\t"), cells: values.join("\t") };
}
function fieldTable(lines, records, mixed) {
    const rows = lines.map((line, i) => tableRow(line, records[i], mixed));
    const output = [];
    let changed = false;
    for (let i = 0; i < rows.length;) {
        const row = rows[i];
        let end = i + 1;
        if (row)
            while (rows[end]?.message === row.message && rows[end]?.header === row.header)
                end++;
        // A bare clock after a single-column table would read as an extra event.
        if (row && end - i >= 3 && (row.header.includes("\t") || !/^ *\d\d:\d\d:\d\d/.test(lines[end] ?? ""))) {
            if (row.message)
                output.push(row.message);
            output.push(row.header);
            while (i < end)
                output.push(rows[i++].cells);
            changed = true;
        }
        else {
            while (i < end)
                output.push(lines[i++]);
        }
    }
    if (changed)
        return output;
}
function prefixes(lines, log) {
    const output = [];
    for (let i = 0; i < lines.length;) {
        const first = lines[i], next = lines[i + 1];
        if (!log[i] || !log[i + 1] || first === next) {
            output.push(first);
            i++;
            continue;
        }
        let length = 0;
        while (length < first.length && first[length] === next[length])
            length++;
        // Retain the varying field's key so adjacent numeric values remain distinct.
        while (length && !/[\\/ ]/.test(first[length - 1]))
            length--;
        if (length < 16) {
            output.push(first);
            i++;
            continue;
        }
        const prefix = first.slice(0, length);
        let end = i + 2;
        while (log[end] && lines[end].startsWith(prefix))
            end++;
        if (lines[end]?.startsWith("  ")) {
            output.push(...lines.slice(i, end));
        }
        else {
            output.push("[Prefix] " + prefix.trimEnd(), ...lines.slice(i, end).map(value => "  " + value.slice(prefix.trimEnd().length)));
        }
        i = end;
    }
    return output;
}
function shareDirectory(lines, log, newline, ending) {
    if (lines.some(line => line.includes("$D")))
        return;
    const counts = new Map();
    const paths = lines.map((line, i) => {
        if (!log[i])
            return;
        const path = /(?:^|[(\s"])((?:[A-Za-z]:)?[./\\\w-]+[/\\])[\w.-]+:\d+/.exec(line)?.[1];
        if (path && path.length >= 12)
            counts.set(path, (counts.get(path) ?? 0) + 1);
        return path;
    });
    let best = "", score = 0;
    for (const [path, count] of counts) {
        if ((count - 1) * path.length > score) {
            score = (count - 1) * path.length;
            best = path;
        }
    }
    if (!best)
        return;
    const dir = best.slice(0, -1);
    const output = lines.map((line, i) => paths[i] === best ? line.replace(best, "$D" + best.slice(-1)) : line);
    if (output.every((line, i) => line.replaceAll("$D", dir) === lines[i])) {
        return ["[Directory $D] " + dir, ...output].join(newline) + ending;
    }
}
// Check the actual representation, including marker collisions, original row order and whitespace.
function restores(output, lines) {
    const rows = Array(lines.length);
    let index = 0;
    for (let i = 0; i < output.length; i++) {
        while (rows[index] !== undefined)
            index++;
        const line = output[i];
        const group = /^\[Lines ([\d,]+)\] (.+)$/.exec(line);
        const block = /^\[Next (\d+) lines repeat (\d+) times\]$/.exec(line);
        const run = /^(.+)  \(x(\d+)\)$/.exec(line);
        if (group) {
            for (const n of group[1].split(","))
                rows[Number(n) - 1] = group[2];
        }
        else if (block) {
            const width = Number(block[1]);
            for (let n = 0; n < width * Number(block[2]); n++)
                rows[index++] = output[i + 1 + n % width];
            i += width;
        }
        else if (run) {
            for (let n = 0; n < Number(run[2]); n++)
                rows[index++] = run[1];
        }
        else if (line.startsWith("[Prefix] ")) {
            while (output[i + 1]?.startsWith("  "))
                rows[index++] = line.slice(9) + output[++i].slice(2);
        }
        else
            rows[index++] = line;
    }
    return rows.length === lines.length && lines.every((line, i) => rows[i] === line);
}
export function layoutCandidates(lines, newline, ending, records, proseTargets) {
    const result = [];
    const log = lines.map(line => diagnostic.test(line) || stack.test(line) || structured.test(line));
    const hasLog = log.some(Boolean);
    const content = lines.filter(Boolean);
    const repeats = new Set(content).size < content.length;
    if (repeats && (hasLog || lines.every(line => !line || plainLine.test(line) || heading.test(line)))) {
        const folded = blocks(lines, hasLog ? log : lines.map(Boolean));
        if (folded.length && folded.length < lines.length && restores(folded, lines)) {
            result.push(folded.join(newline) + ending);
        }
    }
    if (lines.some(line => line.includes("  (x")))
        return result;
    if (!hasLog && proseTargets && !lines.some(line => compilerDiagnostic.test(line))) {
        const prose = lines.join(newline) + ending;
        const compact = compactProse(prose, proseTargets, result[0]);
        if (compact.length < prose.length)
            result.push(compact);
    }
    if (hasLog) {
        if (lines.length >= 3 && !lines.some(line => line.includes("\t") || line.startsWith("time on "))) {
            const table = fieldTable(lines, records, false);
            if (table)
                result.push(table.join(newline) + ending);
            if (records.some(row => row && row[1][0] !== "[")) {
                const events = fieldTable(lines, records, true);
                if (events)
                    result.push(events.join(newline) + ending);
            }
        }
        const shared = shareDirectory(lines, log, newline, ending);
        if (shared)
            result.push(shared);
        const layouts = [prefixes(lines, log)];
        if (repeats && !hasSections(lines))
            layouts.push(positions(lines, log));
        for (const output of layouts) {
            if (output.length !== lines.length && restores(output, lines))
                result.push(output.join(newline) + ending);
        }
    }
    if (repeats && lines.includes("")) {
        const separator = newline + newline;
        const parts = lines.join(newline).split(separator);
        const output = [];
        for (let i = 0; i < parts.length;) {
            let end = i + 1;
            if (paragraph.test(parts[i]))
                while (parts[end] === parts[i])
                    end++;
            const count = end - i;
            output.push((count > 1 ? "[Paragraph repeated " + count + " times]" + newline : "") + parts[i]);
            i = end;
        }
        if (output.length < parts.length)
            result.push(output.join(separator) + ending);
    }
    return result;
}
