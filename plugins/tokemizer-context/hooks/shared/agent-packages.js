export function releaseFile(version, file) {
    return `https://github.com/nowusman/tokemizer-plugins/releases/download/tokemizer-agent-v${version}/${file}`;
}
export function hookInstaller(version, client) {
    const file = `tokemizer-hooks-${version}.tgz`;
    const args = client ? "install " + client : "install";
    return {
        file,
        download: releaseFile(version, file),
        npm: `npx @tokemizer/hooks@${version} ${args}`,
        manual: `node package/setup.mjs ${args}`,
    };
}
