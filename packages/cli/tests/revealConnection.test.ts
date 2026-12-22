import { afterEach, expect, test, vi } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

afterEach(() => vi.unstubAllGlobals());

const failRevealRequestsWith = (cause: object | undefined) => {
    const realFetch = globalThis.fetch;

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (String(url).endsWith('/reveal')) {
            throw new TypeError('fetch failed', { cause });
        }

        return realFetch(url, init);
    });
};

const hostOfServer = () => new URL(fixture.burnPass.origin).host;

const NOTHING_SENT = [
    { errors: [{ code: 'ECONNREFUSED' }, { code: 'ECONNREFUSED' }] },
    { code: 'ENOTFOUND' },
    { code: 'EAI_AGAIN' },
    { code: 'UND_ERR_CONNECT_TIMEOUT' },
    { code: 'EHOSTUNREACH' },
    { code: 'ENETUNREACH' },
    { code: 'CERT_HAS_EXPIRED' },
    { code: 'ERR_TLS_CERT_ALTNAME_INVALID' },
    { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' },
];

const MAY_HAVE_BEEN_SENT = [
    { code: 'ECONNRESET' },
    { code: 'UND_ERR_SOCKET' },
    { code: 'UND_ERR_HEADERS_TIMEOUT' },
    { code: 'UND_ERR_BODY_TIMEOUT' },
    { code: 'ETIMEDOUT' },
    { code: 'EPIPE' },
    { code: 'SOMETHING_NEW' },
    undefined,
];

test.each(NOTHING_SENT)('a reveal that fails with %j proves nothing was sent', async (cause) => {
    const shareLink = await fixture.shareSecret();
    failRevealRequestsWith(cause);

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toBe(`Couldn't reach ${hostOfServer()}. Check your internet connection.`);
});

test.each(MAY_HAVE_BEEN_SENT)('a reveal that fails with %j may have been received', async (cause) => {
    const shareLink = await fixture.shareSecret();
    failRevealRequestsWith(cause);

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toBe(
        `The connection to ${hostOfServer()} closed before the secret arrived, so it may already be deleted. Try again. If it's gone, ask the sender for a new link.`,
    );
});

test('a reply reveal that fails after sending says the reply may already be deleted', async () => {
    const { requestLink, secretRequestId } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');
    failRevealRequestsWith({ code: 'UND_ERR_HEADERS_TIMEOUT' });

    const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env: fixture.env });

    expect(revealed.notices).toContain('closed before the reply arrived, so it may already be deleted.');
});

test('a request that is not a reveal and fails after sending is still reported as unreachable', async () => {
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        const isStoringSecret = init?.method === 'POST' && String(url).endsWith('/api/secrets');

        if (isStoringSecret) {
            throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
        }

        return realFetch(url, init);
    });

    const shared = await runBurnPassInTest(['share'], { env: fixture.env, stdin: 'staging-db-password' });

    expect(shared.notices).toBe(`Couldn't reach ${hostOfServer()}. Check your internet connection.`);
});

const failDeletesAfterTheServerActed = () => {
    const realFetch = globalThis.fetch;

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (init?.method !== 'DELETE') {
            return realFetch(url, init);
        }

        await realFetch(url, init);
        throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    });
};

test('a destroy whose connection closed after the server acted does not say the server was unreachable', async () => {
    const shareLink = await fixture.shareSecret();
    failDeletesAfterTheServerActed();

    const destroyed = await runBurnPassInTest(['destroy', shareLink], { env: fixture.env });

    expect(destroyed.exitCode).toBe(1);
    expect(destroyed.notices).toContain(hostOfServer());
    expect(destroyed.notices).not.toContain("Couldn't reach");
    expect(fixture.burnPass.secrets.size).toBe(0);
});

test('a cancel whose connection closed after the server acted does not say the server was unreachable', async () => {
    const { secretRequestId } = await fixture.requestSecret();
    failDeletesAfterTheServerActed();

    const cancelled = await runBurnPassInTest(['cancel', secretRequestId], { env: fixture.env });

    expect(cancelled.exitCode).toBe(1);
    expect(cancelled.notices).not.toContain("Couldn't reach");
    expect(fixture.burnPass.secretRequests.size).toBe(0);
});

test('a destroy that fails before anything was sent still says the server was unreachable', async () => {
    const shareLink = await fixture.shareSecret();
    vi.stubGlobal('fetch', async () => {
        throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    });

    const destroyed = await runBurnPassInTest(['destroy', shareLink], { env: fixture.env });

    expect(destroyed.notices).toBe(`Couldn't reach ${hostOfServer()}. Check your internet connection.`);
});
