import profile from "./paste-log-profile.js";
const stack = new RegExp(profile.stack_frame);
export const timestamp = "(?:" + profile.timestamp + "|" + profile.iso_timestamp + "|\\[" + profile.iso_timestamp + "\\])";
export const diagnostic = new RegExp("^(?:" + timestamp + " )?(?:" + profile.plain_severity + ")", "i");
export const compilerDiagnostic = /^((?:[A-Za-z]:)?[\w./\\+-]+\.[a-zA-Z0-9]+(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\)))(: | - )((?:error|warning)\b[^\[\]]+)$/;
const structured = /^(?:[0-9]{4}-[0-9]{2}-[0-9]{2}T\S+ |(?:[\w.-]+=\S+ ){2}|(?:[A-Za-z]:)?[./\\][\w./\\-]+:\d+: )/;
const reserved = /^\[(?:Next \d+ lines repeat|Lines [\d,]+\]|Prefix\]|Paragraph repeated|same diagnostic|Directory \$D\])/m;
const paragraph = /^[\p{L}][\p{L}\p{M}\p{N} ,;.!?،。！？؟\r\n-]{38,}[.!?。！？؟]$/u;
export const literalTask = new RegExp([profile.literal_task, profile.literal_instruction, profile.literal_log].join("|"), "i");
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
function blocks(lines, log) {
    const output = [];
    for (let i = 0; i < lines.length;) {
        let best = 0, repeats = 0;
        for (let width = 1; width <= 128 && i + width * 2 <= lines.length && log[i + width - 1]; width++) {
            if (lines[i] !== lines[i + width])
                continue;
            let n = width;
            while (lines[i + n] === lines[i + n % width])
                n++;
            const times = Math.floor(n / width);
            if ((times - 1) * width > (repeats - 1) * best) {
                best = width;
                repeats = times;
                if (i + n === lines.length)
                    break;
            }
        }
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
// Use the server's tabular logfmt layout when field names repeat but the first value varies.
function fieldTable(lines) {
    if (lines.length < 3 || !/^(INFO|DEBUG) \w+=/.test(lines[0]))
        return;
    const [level, ...fields] = lines[0].split(" ");
    const keys = fields.map(field => field.split("=", 1)[0]);
    if (keys.length < 2 || keys.includes("timestamp") || new Set(keys).size !== keys.length ||
        keys.some(key => !/^[A-Za-z_][\w.-]*$/.test(key)))
        return;
    const output = [level, keys.join("\t")];
    for (const line of lines) {
        const [heading, ...cells] = line.split(" ");
        if (heading !== level || cells.length !== keys.length)
            return;
        const values = cells.map((cell, i) => cell.slice(keys[i].length + 1));
        if (!values.every((value, i) => /^[\w./:+%-]+$/.test(value) && cells[i] === keys[i] + "=" + value))
            return;
        output.push(values.join("\t"));
    }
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
export function layoutCandidates(lines, newline, ending) {
    const result = [];
    if (lines.some(line => reserved.test(line) || line.includes("  (x")))
        return result;
    const log = lines.map(line => diagnostic.test(line) || stack.test(line) || structured.test(line));
    if (log.some(Boolean)) {
        const table = fieldTable(lines);
        if (table)
            result.push(table.join(newline) + ending);
        const shared = shareDirectory(lines, log, newline, ending);
        if (shared)
            result.push(shared);
        for (const output of [blocks(lines, log), positions(lines, log), prefixes(lines, log)]) {
            if (output.length <= lines.length + 1 && restores(output, lines))
                result.push(output.join(newline) + ending);
        }
    }
    if (lines.includes("")) {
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
