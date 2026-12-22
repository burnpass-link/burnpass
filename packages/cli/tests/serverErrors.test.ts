import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';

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
    [429, { message: 'Too Many Attempts.' }, 'Too many requests'],
    [500, { message: 'Server Error' }, 'The server returned HTTP 500'],
    [502, null, 'The server returned HTTP 502'],
    [418, null, 'The server returned HTTP 418'],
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

test('an error nothing else covers is shown with its own words', async () => {
    const origin = await startServerAnswering(200, { id: 'abc', manage_token: 'token', expires_at: 'soon' });
    vi.stubGlobal('fetch', () => {
        throw new TypeError('The network layer broke');
    });

    const failed = await shareAgainst(origin);
    vi.unstubAllGlobals();

    expect(failed.exitCode).toBe(1);
    expect(failed.notices).toBe('Unexpected error: The network layer broke');
});

test.each([
    ['no answer body', null],
    ['an empty answer', {}],
    ['an answer with no id', { manage_token: 'token', expires_at: 'soon' }],
    ['an answer with an empty id', { id: '', manage_token: 'token', expires_at: 'soon' }],
    ['an answer with no manage token', { id: 'abc', expires_at: 'soon' }],
])('a 201 with %s never prints or saves a link', async (_, body) => {
    const origin = await startServerAnswering(201, body);

    const shared = await shareAgainst(origin);
    const requested = await runBurnPassInTest(['request', 'Stripe API key'], {
        env: { ...fixture.env, BURNPASS_ORIGIN: origin },
    });

    for (const failed of [shared, requested]) {
        expect(failed.exitCode).toBe(1);
        expect(failed.output).toBe('');
        expect(failed.notices).toBe("The server's response was incomplete. Try again in a minute.");
    }
    expect(
        await readFile(join(fixture.workDirectory, 'config', 'burnpass', 'links.json'), 'utf8').catch(() => ''),
    ).not.toContain('token');
});

const COMPLETE_STORED_ANSWER = { id: 'abc123', manage_token: 'token-1', expires_at: '2099-01-01T00:00:00Z' };

test.each([
    ['an expiry that is not a date', { ...COMPLETE_STORED_ANSWER, expires_at: 'soon' }],
    ['an empty expiry', { ...COMPLETE_STORED_ANSWER, expires_at: '' }],
    ['an empty manage token', { ...COMPLETE_STORED_ANSWER, manage_token: '' }],
    ['an empty id', { ...COMPLETE_STORED_ANSWER, id: '' }],
    ['an id with a slash', { ...COMPLETE_STORED_ANSWER, id: 'abc/123' }],
    ['an id with a space', { ...COMPLETE_STORED_ANSWER, id: 'abc 123' }],
])('a stored answer with %s shows no link and saves nothing', async (_, answer) => {
    const origin = await startServerAnswering(201, answer);

    const failed = await shareAgainst(origin);

    expect(failed.exitCode).toBe(1);
    expect(failed.output).toBe('');
    expect(failed.notices).toContain('incomplete');
    expect(
        await readFile(join(fixture.workDirectory, 'config', 'burnpass', 'links.json')).catch(() => null),
    ).toBeNull();
});

test('a stored answer that is complete shows a link and saves it', async () => {
    const origin = await startServerAnswering(201, COMPLETE_STORED_ANSWER);

    const shared = await shareAgainst(origin);

    expect(shared.exitCode).toBe(0);
    expect(shared.output).toContain('/s/abc123#');
    expect(await readFile(join(fixture.workDirectory, 'config', 'burnpass', 'links.json'), 'utf8')).toContain('abc123');
});
