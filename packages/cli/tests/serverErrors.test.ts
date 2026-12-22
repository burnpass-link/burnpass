import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

const servers: ReturnType<typeof createServer>[] = [];

afterEach(() => Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))));

const startServerAnswering = async (status: number, body: object | null) => {
    const server = createServer((_, response) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(body ? JSON.stringify(body) : undefined);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const shareAgainst = async (origin: string) =>
    runBurnPassInTest(['share'], { env: { ...fixture.env, BURNPASS_ORIGIN: origin }, stdin: 'staging-db-password' });

test.each([
    [429, { message: 'Too Many Attempts.' }, 'Too many tries'],
    [500, { message: 'Server Error' }, 'problem on its side'],
    [502, null, 'problem on its side'],
])('a %i answer is shown in BurnPass words, whatever the server says', async (status, body, expectedNotice) => {
    const origin = await startServerAnswering(status, body);

    const failed = await shareAgainst(origin);

    expect(failed.exitCode).toBe(1);
    expect(failed.notices).toContain(expectedNotice);
    expect(failed.notices).not.toContain('Too Many Attempts');
    expect(failed.notices).not.toContain('Server Error');
});

test('a message the server gives for a mistake the person can fix is passed on', async () => {
    const origin = await startServerAnswering(422, { message: 'That passphrase is incorrect.' });

    const failed = await shareAgainst(origin);

    expect(failed.notices).toBe('That passphrase is incorrect.');
});

test('a server that cannot be reached is named', async () => {
    const origin = await startServerAnswering(200, {});
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));

    const failed = await shareAgainst(origin);

    expect(failed.exitCode).toBe(1);
    expect(failed.notices).toContain(`Couldn't reach ${new URL(origin).host}`);
});

test('an error nothing else covers is shown with its own words, and never with what is inside the saved links file', async () => {
    const configFolder = join(await mkdtemp(join(tmpdir(), 'burnpass-cli-')), 'burnpass');
    await mkdir(configFolder);
    await writeFile(join(configFolder, 'links.json'), 'manage-token-9f3a');

    const failed = await runBurnPassInTest(['share'], {
        env: { ...fixture.env, XDG_CONFIG_HOME: join(configFolder, '..') },
        stdin: 'staging-db-password',
    });

    expect(failed.exitCode).toBe(1);
    expect(failed.notices).toContain('Something went wrong');
    expect(failed.notices).not.toContain('manage-tok');
});
