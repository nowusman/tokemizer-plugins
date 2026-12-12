// Claude Code's mod isolate exposes URL, WebCrypto and AbortController, but not fetch Headers
// or AbortSignal.timeout. Supply the two Fetch interface pieces consumed by the shared core.
class ModHeaders {
    values = new Map();
    constructor(init) { if (!init)
        return; const pairs = typeof init.entries === "function" ? init.entries() : Array.isArray(init) ? init : Object.entries(init); for (const [k, v] of pairs)
        this.set(k, v); }
    get(k) { return this.values.get(k.toLowerCase()) ?? null; }
    set(k, v) { if (!/^[\w-]+$/.test(k) || /[\r\n]/.test(v))
        throw Error("Invalid header"); this.values.set(k.toLowerCase(), String(v)); }
    entries() { return this.values.entries(); }
    [Symbol.iterator]() { return this.entries(); }
}
if (typeof globalThis.Headers === "undefined")
    Object.defineProperty(globalThis, "Headers", { value: ModHeaders });
if (typeof AbortSignal.timeout !== "function")
    Object.defineProperty(AbortSignal, "timeout", { value: (ms) => { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; } });
if (typeof AbortSignal.prototype.throwIfAborted !== "function")
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", { value: function () { if (this.aborted)
            throw Error("Cancelled."); } });
