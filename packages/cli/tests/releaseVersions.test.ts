import { readFile } from 'node:fs/promises';
import { expect, test } from 'vite-plus/test';

const readRepositoryFile = (path: string): Promise<string> => {
    return readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
};

const readCliPackageJson = async () => JSON.parse(await readRepositoryFile('packages/cli/package.json'));

test('the MCP Registry entry names the version being published to npm', async () => {
    const packageJson = await readCliPackageJson();
    const serverJson = JSON.parse(await readRepositoryFile('packages/cli/server.json'));

    expect(serverJson.name).toBe(packageJson.mcpName);
    expect([serverJson.version, serverJson.packages[0].version]).toEqual([packageJson.version, packageJson.version]);
});

test('the plugin has the version of the CLI it runs', async () => {
    const { version } = await readCliPackageJson();
    const pluginJson = JSON.parse(await readRepositoryFile('plugins/burnpass/.claude-plugin/plugin.json'));
    const skill = await readRepositoryFile('plugins/burnpass/skills/burnpass/SKILL.md');

    expect(pluginJson.version).toBe(version);
    expect([...new Set(skill.match(/burnpass@[\d.]+/g))]).toEqual([`burnpass@${version}`]);
});
