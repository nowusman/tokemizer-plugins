// No credential material crosses a process boundary. POSIX system utilities only inspect or
// restrict modes/ownership; on Windows inherit the user's LOCALAPPDATA profile ACL.
export const normalized = (p) => p.replaceAll("\\", "/").replace(/\/+$/u, "");
const same = (a, b) => /^[a-z]:/i.test(a) ? normalized(a).toLowerCase() === normalized(b).toLowerCase() : normalized(a) === normalized(b);
const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
const fail = () => new Error("Tokemizer needs protected user storage.");
const ABANDONED_MOD_LOCK_MS = 30_000;
function checkedOutput(result) {
    if (result.exitCode !== 0)
        throw fail();
    return result.stdout.trim();
}
export async function privateStores($) {
    const platform = (await $.session.info()).platform, win = platform === "windows";
    const base = win ? await $.env.get("LOCALAPPDATA") : await $.env.get("HOME");
    if (!base || (win ? !/^[A-Z]:[/\\]/i.test(base) : !base.startsWith("/")))
        throw fail();
    const home = normalized(base), root = home + (win ? "/Tokemizer" : "/.tokemizer");
    async function inspect(p, kind) { const s = await $.fs.stat(p, { resolve: true }); if (!s.realPath || !same(s.realPath, p) || s.isLink || s.kind !== kind)
        throw fail(); return s; }
    let uid;
    async function mode(p, expected, dir = false) {
        if (win)
            return;
        uid ??= checkedOutput(await $.process.run(["/usr/bin/id", "-u"], { timeoutMs: 2000 }));
        const result = platform === "macos"
            ? await $.process.run(["/usr/bin/stat", "-f", "%u:%Lp", p], { timeoutMs: 2000 })
            : await $.process.run(["/usr/bin/stat", "-c", "%u:%a", p], { timeoutMs: 2000 });
        const [owner, bits] = checkedOutput(result).split(":");
        if (owner !== uid || !/^\d{3,4}$/.test(bits))
            throw fail();
        if (dir ? !!(parseInt(bits, 8) & 0o022) : parseInt(bits, 8) !== expected)
            throw fail();
    }
    async function dir(p) {
        if (!await $.fs.exists(p)) {
            if (win) {
                const marker = p + "/.init-" + id();
                await $.fs.write(marker, "", { ifVersion: 0 });
                await $.fs.remove(marker);
            }
            else
                checkedOutput(await $.process.run(["/bin/mkdir", "-p", "-m", "700", p], { timeoutMs: 2000 }));
        }
        await inspect(p, "dir");
        if (!win) {
            await mode(p, 0, true);
            checkedOutput(await $.process.run(["/bin/chmod", "700", p], { timeoutMs: 2000 }));
            await mode(p, 0o700);
        }
    }
    await inspect(home, "dir");
    await mode(home, 0, true);
    await dir(root);
    const creds = root + "/credentials";
    await dir(creds);
    function store(directory, name) {
        const target = directory + "/" + name + ".json", lock = directory + "/" + name + ".lock";
        async function checked(p) { await inspect(directory, "dir"); return inspect(p, "file"); }
        let active;
        async function assertOwner() {
            const claim = active;
            if (!claim)
                throw fail();
            const st = await checked(lock);
            if (st.version !== claim.version || await $.fs.read(lock) !== claim.owner)
                throw fail();
        }
        async function reclaimAbandonedMod() {
            try {
                const st = await checked(lock);
                if (!Number.isSafeInteger(st.version) || st.version <= 0 || !Number.isFinite(st.mtimeMs) || Date.now() - st.mtimeMs <= ABANDONED_MOD_LOCK_MS || st.size > 80)
                    return;
                // A PID lock belongs to a Node host; age alone cannot prove that owner is dead.
                if (!/^mod:[a-f0-9]{32}$/u.test(await $.fs.read(lock)))
                    return;
                await $.fs.remove(lock, { ifVersion: st.version });
            }
            catch { /* A competitor may have removed or replaced the lock. Retry acquisition. */ }
        }
        return {
            async read() { if (!await $.fs.exists(target))
                return null; const st = await checked(target); if (st.size > 65536)
                throw fail(); await mode(target, 0o600); return $.fs.read(target); },
            async write(raw) {
                await assertOwner();
                const p = target + "." + id() + ".tmp";
                if (!(await $.fs.write(p, "", { ifVersion: 0 })).isSet)
                    throw fail();
                try {
                    await checked(p);
                    if (!win)
                        checkedOutput(await $.process.run(["/bin/chmod", "600", p], { timeoutMs: 2000 }));
                    await mode(p, 0o600);
                    await $.fs.write(p, raw);
                    await mode(p, 0o600);
                    await assertOwner();
                    await $.fs.rename(p, target);
                }
                finally {
                    if (await $.fs.exists(p))
                        await $.fs.remove(p);
                }
            },
            async clear() { await assertOwner(); if (await $.fs.exists(target)) {
                const targetState = await checked(target);
                await assertOwner();
                await $.fs.remove(target, { ifVersion: targetState.version });
            } },
            async locked(work) {
                const until = Date.now() + 8000, owner = "mod:" + id();
                for (;;) {
                    const lockResult = await $.fs.write(lock, owner, { ifVersion: 0 });
                    if (lockResult.isSet) {
                        active = { owner, version: lockResult.version };
                        try {
                            return await work();
                        }
                        finally {
                            active = undefined;
                            await $.fs.remove(lock, { ifVersion: lockResult.version });
                        }
                    }
                    if (Date.now() >= until)
                        throw new Error("Tokemizer settings are in use; retry.");
                    await reclaimAbandonedMod();
                    await new Promise(r => setTimeout(r, 80));
                }
            }
        };
    }
    return { credentials: store(creds, "claude-code"), approvals: store(root, "workspaces") };
}
