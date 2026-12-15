const fileExtensions = [".log", ".txt", ".diff", ".patch", ".md", ".json"];
export const AGENT_FILE_ACCEPT = fileExtensions.join(",");
export const AGENT_FILE_FORMATS = fileExtensions.join(", ");
export const MAX_PASTE_CHARS = 200_000;
export const MAX_AGENT_FILE_BYTES = 4 * MAX_PASTE_CHARS;
// The API counts Unicode code points, not UTF-8 bytes or UTF-16 code units.
export function fitsPaste(text, limit = MAX_PASTE_CHARS) {
    return text.length <= limit || (text.length <= 2 * limit && Array.from(text).length <= limit);
}
export function validDraftText(text) {
    return typeof text === "string" && Boolean(text.trim()) && !text.includes("\0") && fitsPaste(text);
}
export function agentFileSourceType(name) {
    if (/\.log$/i.test(name))
        return "log";
    if (/\.(diff|patch)$/i.test(name))
        return "diff";
    if (/\.coding-context\.json$/i.test(name))
        return "coding_context";
    return "text";
}
export function isAgentSourceReference(value) {
    return typeof value === "string" && /^tzs_[a-f0-9]{32}\.[a-f0-9]{24}$/.test(value);
}
export async function readAgentFile(file) {
    const name = file.name.toLowerCase();
    if (!fileExtensions.some(extension => name.endsWith(extension))) {
        throw new Error(`${file.name} isn’t supported. Choose one of ${AGENT_FILE_FORMATS}.`);
    }
    if (file.size > MAX_AGENT_FILE_BYTES)
        throw new Error("Choose a file up to 800 KB.");
    const bytes = await file.arrayBuffer();
    let content;
    try {
        content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    }
    catch {
        throw new Error("Save the file as UTF-8 text and try again.");
    }
    if (content.includes("\0"))
        throw new Error("Choose a UTF-8 text file without null characters.");
    if (!content.trim())
        throw new Error("Choose a file that contains text.");
    if (!fitsPaste(content))
        throw new Error("Choose a file with up to 200,000 characters.");
    return content;
}
