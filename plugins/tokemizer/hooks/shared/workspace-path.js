// These paths may hold credentials, package configuration, or generated content.
// A matching segment makes the whole path ineligible for a workspace read.
const EXCLUDED_NAMES = new Set([
    ".git", ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker",
    ".npmrc", ".pypirc", ".netrc", ".git-credentials", ".venv",
    "build", "dist", "node_modules", "vendor", "__pycache__",
]);
const EXCLUDED_PATTERN = /^(?:\.env.*|id_(?:rsa|dsa|ecdsa|ed25519).*|credentials.*|secrets\..*|.*\.tfstate.*|.*\.tfvars|.*\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ovpn))$/i;
export function relativeWorkspacePath(name) {
    if (typeof name !== "string" || name.includes("\\") || name.split("/").some(part => !part || part === "." || part === ".." || part !== part.replace(/[ .]+$/, "") ||
        /[:\p{C}\p{Zl}\p{Zp}]/u.test(part) || EXCLUDED_NAMES.has(part.toLowerCase()) || EXCLUDED_PATTERN.test(part))) {
        throw new Error("Choose a shared file relative to the workspace.");
    }
    return name;
}
