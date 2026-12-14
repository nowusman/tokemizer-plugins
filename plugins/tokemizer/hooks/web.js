// Keep the shared client's Fetch helpers local to this mod.
export class Headers {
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
export function timeoutSignal(ms) {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
}
