import { contract } from "./contract.js";
const obj = (properties, ...required) => ({ type: "object", properties, required, additionalProperties: false });
const str = (maxLength) => ({ type: "string", minLength: 1, maxLength });
const integer = (maximum = Number.MAX_SAFE_INTEGER) => ({ type: "integer", minimum: 1, maximum });
const action = (commands) => obj({ action: { type: "string", enum: commands }, account_only: { type: "boolean", const: true } }, "action");
const path = str(4096);
const sharedSourceReference = "^tzs_[a-f0-9]{32}\\.[a-f0-9]{24}$";
const sharedTool = { name: "prepare_context", description: "Use an authorized Tokemizer source reference to triage a failing build, test log, stack trace, or large file before reading the whole source. Returns compact evidence. When preparation saves tokens, it uses the connected account's Tokemizer balance.",
    inputSchema: obj({ source_ref: { ...str(110), pattern: sharedSourceReference }, task: str(2000), task_scoped: { type: "boolean" }, remove_pii: { type: "boolean", const: true } }, "source_ref", "task") };
const schemas = {
    expand_context: obj({ handle: str(110), contains: str(160), start_line: integer(), end_line: integer(),
        start_column: integer(), end_column: integer(), source_version: str(64) }, "handle"),
    tokemizer: action(contract.actions),
    search_workspace: obj({ query: str(128), limit: integer(25), within: path,
        cursor: obj({ path, line: integer() }, "path", "line") }, "query"),
    read_workspace_context: obj({ path, ranges: { type: "array", minItems: 1, maxItems: 8,
            items: obj({ path, first: integer(), last: integer(), version: str(64) }, "path", "first", "last") }, symbol: str(128), within: path }),
    diff_workspace_file: obj({ path, staged: { type: "boolean" } }, "path"),
};
function valid(s, v) {
    switch (s.type) {
        case "boolean": return typeof v === "boolean" && (s.const === undefined || v === s.const);
        case "integer": return typeof v === "number" && Number.isSafeInteger(v) && v >= s.minimum && v <= s.maximum;
        case "string": return typeof v === "string" && v.length >= (s.minLength ?? 0)
            && v.length <= (s.maxLength ?? Infinity) && (!s.pattern || new RegExp(s.pattern).test(v)) && (!s.enum || s.enum.includes(v));
        case "array": return Array.isArray(v) && v.length >= s.minItems && v.length <= s.maxItems && v.every(x => valid(s.items, x));
        case "object": {
            if (!v || typeof v !== "object" || Array.isArray(v))
                return false;
            const a = v;
            return s.required.every(k => Object.hasOwn(a, k)) && Object.keys(a).every(k => Object.hasOwn(s.properties, k) && valid(s.properties[k], a[k]));
        }
    }
}
export function createToolRegistry(services, advertiseNativeWorkspace = false) {
    const actionSchema = action(services.controls ? services.controlActions ?? contract.actions : ["status"]);
    const readSchema = services.workspace?.symbol ? schemas.read_workspace_context : obj({ path, ranges: schemas.read_workspace_context.properties.ranges });
    async function list() {
        const names = ["expand_context", "tokemizer"];
        const ws = services.workspace;
        if (ws || advertiseNativeWorkspace) {
            const c = advertiseNativeWorkspace ? { read: true, search: true, diff: true } : await ws.files.capabilities().catch(() => ({ read: false, search: false, diff: false }));
            if (c.read)
                names.push("read_workspace_context");
            if (c.search)
                names.push("search_workspace");
            if (c.diff)
                names.push("diff_workspace_file");
        }
        const base = names.map(name => ({ name, description: contract.tools[name],
            inputSchema: name === "tokemizer" ? (advertiseNativeWorkspace ? action(contract.actions) : actionSchema) : name === "read_workspace_context" ? readSchema : schemas[name] }));
        return services.prepareSharedSource ? [...base, sharedTool] : base;
    }
    const supports = (name) => Object.hasOwn(schemas, name) || (name === sharedTool.name && !!services.prepareSharedSource);
    async function call(name, args, signal) {
        signal?.throwIfAborted();
        if (name === sharedTool.name && services.prepareSharedSource) {
            if (!valid(sharedTool.inputSchema, args) || !args.task.trim())
                throw new Error("Invalid shared source arguments.");
            return services.prepareSharedSource(args, signal);
        }
        if (!Object.hasOwn(schemas, name))
            throw new Error("Unknown Tokemizer tool.");
        const tool = name;
        if (!valid(tool === "tokemizer" ? actionSchema : tool === "read_workspace_context" ? readSchema : schemas[tool], args)) {
            throw new Error("Invalid Tokemizer tool arguments.");
        }
        const a = args;
        if (tool === "expand_context")
            return services.expand(a, signal);
        if (tool === "tokemizer") {
            if (a.account_only && a.action !== "status")
                throw new Error("Invalid Tokemizer status request.");
            switch (a.action) {
                case "status": return services.status(signal, a.account_only === true);
                case "sign_in": return services.controls.signIn(signal);
                case "on": return services.controls.requestApproval(signal);
                case "off": return services.controls.pause(signal);
                case "revoke": return services.controls.revoke(signal);
            }
        }
        const ws = services.workspace;
        if (!ws)
            throw new Error("Workspace tool unavailable.");
        const current = await ws.guard?.();
        const caps = await ws.files.capabilities();
        let result;
        if (tool === "diff_workspace_file" && caps.diff)
            result = await ws.files.diff(a.path, a.staged);
        else if (tool === "search_workspace" && caps.search) {
            result = await ws.files.search(a.query, a);
        }
        else if (tool === "read_workspace_context" && caps.read) {
            if ([a.path, a.ranges, a.symbol].filter(x => x !== undefined).length !== 1 || (a.within && !a.symbol))
                throw new Error("Choose a file path, ranges, or one symbol.");
            if (a.path)
                result = await ws.files.read(a.path);
            else if (a.ranges)
                result = await ws.files.ranges(a.ranges);
            else
                result = await ws.symbol(a.symbol, a.within ?? "", signal);
        }
        else
            throw new Error("Workspace tool unavailable.");
        signal?.throwIfAborted();
        // present owns formatting, authorization and deferred release. No raw-return fallback.
        if (current && !await current())
            throw new Error("Workspace access changed.");
        return ws.present(tool, result, signal, current, a);
    }
    return { list, call, supports };
}
