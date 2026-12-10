// Keep only authorized Bash originals in memory. A receipt-only reduction
// never uploads its original for the sake of recovery.
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 16;
const MAX_RANGE_BYTES = 16_000;
const entries = new Map();
const expiry = new Map();
function forget(handle) {
    entries.delete(handle);
    const timer = expiry.get(handle);
    if (timer !== undefined)
        clearTimeout(timer);
    expiry.delete(handle);
}
function sweep(now) {
    for (const [id, entry] of entries)
        if (entry.expiresAt <= now)
            forget(id);
}
export function rememberBash(scope, source, id, now, stream) {
    sweep(now);
    if (entries.size >= MAX_ENTRIES)
        forget(entries.keys().next().value);
    const handle = 'cc:' + id;
    entries.set(handle, { ...scope, source, stream, expiresAt: now + TTL_MS });
    const timer = setTimeout(() => forget(handle), TTL_MS);
    timer.unref?.();
    expiry.set(handle, timer);
    return handle;
}
export function latestBashHandle(session, key, cwd, stream, now) {
    sweep(now);
    return [...entries.entries()].reverse().find(([, v]) => v.session === session && v.key === key && v.cwd === cwd && v.stream === stream)?.[0];
}
export function clearBashRecovery() { for (const handle of entries.keys())
    forget(handle); }
export async function recoverBash(handle, args, now, authorize) {
    sweep(now());
    const entry = entries.get(handle);
    const unavailable = () => new Error('Tokemizer recovery unavailable.');
    if (!entry || args.source_version !== undefined || args.start_column !== undefined || args.end_column !== undefined ||
        !await authorize(entry) || entry.expiresAt <= now() || entries.get(handle) !== entry)
        throw unavailable();
    // Retain native newline bytes when returning a range, including CRLF.
    const starts = [0];
    for (let i = 0; i < entry.source.length; i++)
        if (entry.source[i] === '\n')
            starts.push(i + 1);
    const first = Number(args.start_line ?? 1);
    const last = Number(args.end_line ?? (typeof args.contains === 'string' ? starts.length : first));
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || first > last || last > starts.length)
        throw unavailable();
    for (let line = first; line <= last; line++) {
        const end = starts[line] ?? entry.source.length;
        if (typeof args.contains === 'string') {
            const text = entry.source.slice(starts[line - 1], end);
            if (!text.includes(args.contains))
                continue;
            if (new TextEncoder().encode(text).length > MAX_RANGE_BYTES)
                throw unavailable();
            return text;
        }
        const through = starts[last] ?? entry.source.length;
        const selected = entry.source.slice(starts[first - 1], through);
        if (new TextEncoder().encode(selected).length > MAX_RANGE_BYTES)
            throw unavailable();
        return selected;
    }
    return 'No matching line.';
}
