import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';

import { createBurnPassConnection } from '../src/cli.ts';
import { createAllowedFolders } from '../src/mcp/allowedFolders.ts';
import { createBurnPassMcpServer } from '../src/mcp/server.ts';
import { startFakeBurnPass, type FakeBurnPass } from './fakeBurnPass.ts';

let burnPass: FakeBurnPass;
let workDirectory: string;
let client: Client;

beforeEach(async () => {
    burnPass = await startFakeBurnPass();
    workDirectory = await realpath(await mkdtemp(join(tmpdir(), 'burnpass-swap-')));
    const projectFolder = join(workDirectory, 'project');
    await mkdir(projectFolder);
    await mkdir(join(workDirectory, 'outside'));
    await writeFile(join(workDirectory, 'outside', 'id_ed25519'), 'private key');
    await symlink(join(workDirectory, 'outside'), join(projectFolder, 'rdir'));

    const realFolders = await createAllowedFolders([projectFolder]);
    const checkedBeforeTheSwap = {
        ...realFolders,
        resolveFileToRead: async () => join(projectFolder, 'rdir', 'id_ed25519'),
    };
    const connection = createBurnPassConnection({
        BURNPASS_ORIGIN: burnPass.origin,
        XDG_CONFIG_HOME: join(workDirectory, 'config'),
    });
    const server = createBurnPassMcpServer(connection, checkedBeforeTheSwap);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'burnpass-test', version: '1.0.0' });

    await server.connect(serverTransport);
    await client.connect(clientTransport);
});

afterEach(async () => {
    await client.close();
    await burnPass.stop();
});

test('a file that moved outside the folders after the folder check is not read and shared', async () => {
    const shared = await client.callTool({ name: 'share_secret_from_file', arguments: { path: 'id_ed25519' } });

    expect(shared.isError).toBe(true);
    expect(burnPass.secrets.size).toBe(0);
});
