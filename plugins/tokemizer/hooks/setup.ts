import type { EngineInterface, PluginOptions } from "claude-code";

export const WINDOWS_PATH = /^(?:[a-z]:[/\\]|\\\\[^\\]|\/\/[^/])/iu;

export function isAbsolutePath(path: string): boolean {
  return /^(?:\/|[a-z]:[/\\]|\\\\[^\\])/iu.test(path) && !path.includes("\0");
}

export function normalized(path: string): string {
  return (WINDOWS_PATH.test(path) ? path.replaceAll("\\", "/") : path).replace(/\/+$/u, "");
}

export async function approvedWorkspace($: EngineInterface, approved: unknown): Promise<boolean> {
  if (typeof approved !== "string" || !isAbsolutePath(approved)) return false;
  try {
    const [root, cwd] = await Promise.all([$.session.root(), $.session.cwd()]);
    const workspacePath = (path: string) => normalized(path.replace(/^[A-Z](?=:[/\\])/u, drive => drive.toLowerCase()));
    const expected = workspacePath(approved);
    return expected === workspacePath(root) && expected === workspacePath(cwd);
  } catch {
    return false;
  }
}

export function preparationHelper(options: PluginOptions) {
  const { optimizer_origin: origin, tokemizer_api_key: apiKey } = options;
  if (typeof apiKey !== "string" || !apiKey.trim() || typeof origin !== "string") return;
  const { url } = import.meta as ImportMeta & { readonly url: string };
  const script = new URL("./run.py", url);
  const pathname = decodeURIComponent(script.pathname);
  const drive = /^\/[a-z]:\//iu.test(pathname);
  const path = script.hostname ? `//${script.hostname}${pathname}` : drive ? pathname.slice(1) : pathname;
  const python = drive || script.hostname ? "python" : "python3";
  return {
    argv: [python, "-I", "-B", path, "prepare"],
    env: {
      TOKEMIZER_API_KEY: apiKey,
      TOKEMIZER_AGENT_ORIGIN: origin,
      PYTHONPATH: "",
      PYTHONHOME: "",
      PYTHONNOUSERSITE: "1",
    },
  };
}
