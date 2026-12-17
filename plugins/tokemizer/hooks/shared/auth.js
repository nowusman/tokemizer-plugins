import { timeoutSignal } from "../web.js";
import { contract } from "./contract.js";
const SCOPES = "context:read draft:prepare offline_access";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const RESOURCE = "/api/mcp/agent";
const ACCOUNT = /^[a-f0-9]{64}$/;
const GRACE_MS = 30_000;
const fail = (reason) => new Error("Tokemizer sign-in: " + reason);
export class ClientVersionError extends Error {
}
const nonempty = (v) => typeof v === "string" && v.length > 0 && !/[\x00-\x20\x7f]/.test(v);
const positive = (v) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
function installId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
}
function baseOrigin(value) {
    const url = new URL(value);
    const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
        url.username || url.password || url.pathname !== "/" || url.search || url.hash)
        throw fail("invalid service origin");
    return url.origin;
}
function session(saved) {
    return { account: saved.account, installationId: saved.installation_id,
        headers: "api_key" in saved ? { "X-API-Key": saved.api_key } : { Authorization: "Bearer " + saved.access_token } };
}
function rotated(data, common, now) {
    const scopes = typeof data.scope === "string" ? data.scope.split(" ") : [];
    if (!nonempty(data.access_token) || !nonempty(data.refresh_token) || !positive(data.expires_in) ||
        String(data.token_type).toLowerCase() !== "bearer" || !["draft:prepare", "context:read"].every(s => scopes.includes(s)) ||
        !scopes.every(s => SCOPES.split(" ").includes(s)))
        throw fail("invalid token response");
    return { ...common, access_token: data.access_token, refresh_token: data.refresh_token,
        expires_at: now + data.expires_in * 1000 };
}
export function createHostAuth(options) {
    const { io, store, host } = options;
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(host))
        throw fail("invalid host");
    const origin = baseOrigin(options.origin), resource = origin + RESOURCE, oauth = resource + "/oauth";
    const client = "tokemizer-" + host;
    const sleep = options.sleep ?? ((ms) => new Promise(done => setTimeout(done, ms)));
    async function request(url, init) {
        let response;
        try {
            response = await io.fetch(url, { ...init, redirect: "error", credentials: "omit",
                cache: "no-store", signal: timeoutSignal(8000) });
        }
        catch {
            throw fail("connection unavailable");
        }
        if (response.status === 409) {
            const required = /^Install Tokemizer (\d+\.\d+\.\d+) to continue\.$/.exec(String((await data(response)).detail));
            if (required)
                throw new ClientVersionError(`The server requires Tokemizer ${required[1]}. You’re using ${contract.version}.`);
            throw fail("request conflict");
        }
        return response;
    }
    const clientHeader = { "X-Tokemizer-Client": `${host}/${contract.version}` };
    const form = (path, fields) => request(oauth + path, { method: "POST",
        headers: { ...clientHeader, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...fields, client_id: client, resource }).toString() });
    async function data(r) {
        try {
            const d = await r.json();
            if (d && typeof d === "object" && !Array.isArray(d))
                return d;
        }
        catch { /* uniform failure */ }
        throw fail("invalid server response");
    }
    async function accountOf(headers, key) {
        const res = await request(key ? origin + "/api/v1/optimize" : resource + "/drafts", { method: "GET", headers: { ...clientHeader, ...headers } });
        const account = res.headers.get("X-Tokemizer-Account");
        if (!res.ok || !account || !ACCOUNT.test(account))
            throw fail("could not verify account");
        return account;
    }
    async function read() {
        const raw = await store.read();
        if (raw === null)
            return null;
        let d;
        try {
            d = JSON.parse(raw);
        }
        catch {
            throw fail("invalid local credential");
        }
        if (!d || d.origin !== origin || d.client_id !== client)
            throw fail("credential belongs to another service or host");
        if (!/^[a-f0-9]{32}$/.test(d.installation_id) || !ACCOUNT.test(d.account) ||
            !(nonempty(d.api_key) ? !("access_token" in d || "refresh_token" in d) :
                nonempty(d.access_token) && nonempty(d.refresh_token) && positive(d.expires_at)))
            throw fail("invalid local credential");
        return d;
    }
    const fresh = (s) => "api_key" in s || s.expires_at > io.now() + GRACE_MS;
    async function refreshLocked(s) {
        const res = await form("/token", { grant_type: "refresh_token", refresh_token: s.refresh_token,
            installation_id: s.installation_id });
        const d = await data(res);
        if (!res.ok) {
            if (res.status === 400 && d.error === "invalid_grant") {
                await store.clear();
                return null;
            }
            throw fail("could not refresh grant");
        }
        const next = rotated(d, s, io.now());
        await store.write(JSON.stringify(next));
        return next;
    }
    async function saveGrant(entry, previous, signal) {
        await store.locked(async () => {
            if ((await store.read()) !== previous)
                throw fail("sign-in changed while approving; retry");
            signal?.throwIfAborted();
            await store.write(JSON.stringify(entry));
        });
    }
    return {
        /** No refresh, request, token, or content leaves the host during local eligibility. */
        async localIdentity() {
            const s = await read();
            return s ? { account: s.account, installationId: s.installation_id } : null;
        },
        async signIn(signal, showCode) {
            signal?.throwIfAborted();
            const previous = await store.read(), installation_id = installId();
            const res = await form("/device_authorization", { scope: SCOPES, installation_id });
            if (!res.ok)
                throw fail("device authorization unavailable");
            const d = await data(res);
            signal?.throwIfAborted();
            if (!nonempty(d.device_code) || !nonempty(d.user_code) || !nonempty(d.verification_uri_complete) ||
                !positive(d.expires_in) || (d.interval !== undefined && !positive(d.interval)))
                throw fail("invalid device response");
            const url = new URL(d.verification_uri_complete);
            if (url.origin !== origin || url.username || url.password)
                throw fail("unexpected verification site");
            const expires = io.now() + d.expires_in * 1000;
            let interval = (typeof d.interval === "number" ? d.interval : 5) * 1000;
            (showCode ?? io.notify)("Tokemizer sign-in code: " + d.user_code);
            await io.openUrl(url.href);
            while (io.now() + interval < expires) {
                await sleep(interval);
                signal?.throwIfAborted();
                if (io.now() >= expires)
                    break;
                const r = await form("/token", { grant_type: DEVICE_GRANT, device_code: d.device_code, installation_id });
                signal?.throwIfAborted();
                const reply = await data(r);
                if (r.ok) {
                    const grant = rotated(reply, { client_id: client, origin, installation_id, account: "" }, io.now());
                    grant.account = await accountOf({ Authorization: "Bearer " + grant.access_token }, false);
                    await saveGrant(grant, previous, signal);
                    return;
                }
                if (r.status === 400 && reply.error === "authorization_pending")
                    continue;
                if ((r.status === 400 || r.status === 429) && reply.error === "slow_down") {
                    interval += 5000;
                    continue;
                }
                throw fail(reply.error === "access_denied" ? "authorization declined" :
                    reply.error === "expired_token" ? "authorization expired" : "device grant unsuccessful");
            }
            throw fail("authorization expired");
        },
        /** User-entered, masked by the host UI; never a model-callable text parameter. */
        async saveApiKey(key, signal) {
            signal?.throwIfAborted();
            if (!nonempty(key))
                throw fail("invalid API key");
            const previous = await store.read();
            const account = await accountOf({ "X-API-Key": key }, true);
            const entry = { origin, client_id: client, installation_id: installId(), account, api_key: key };
            await saveGrant(entry, previous, signal);
        },
        /** Local handshakes can check a fresh grant without triggering a refresh. */
        async localCredentials() {
            const entry = await read();
            return entry && fresh(entry) ? session(entry) : null;
        },
        async credentials() {
            const entry = await read();
            if (!entry || fresh(entry))
                return entry ? session(entry) : null;
            return store.locked(async () => {
                const current = await read();
                if (!current)
                    return null;
                const active = "api_key" in current || fresh(current) ? current : await refreshLocked(current);
                return active ? session(active) : null;
            });
        },
        async signOut() {
            await store.locked(async () => {
                const s = await read();
                if (!s)
                    return;
                try {
                    if ("api_key" in s)
                        return;
                    const active = fresh(s) ? s : await refreshLocked(s);
                    if (!active)
                        return;
                    const r = await request(oauth + "/disconnect", { method: "POST",
                        headers: { ...clientHeader, Authorization: "Bearer " + active.access_token } });
                    if (!r.ok && r.status !== 401)
                        throw fail("revocation unconfirmed");
                }
                catch {
                    throw fail("signed out locally; remote revocation unconfirmed");
                }
                finally {
                    await store.clear();
                }
            });
        },
    };
}
