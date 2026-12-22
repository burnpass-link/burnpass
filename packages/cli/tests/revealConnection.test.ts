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

    expect(revealed.notices).toBe(`Couldn't reach ${hostOfServer()}. Check your internet connection and try again.`);
});

test.each(MAY_HAVE_BEEN_SENT)('a reveal that fails with %j may have been received', async (cause) => {
    const shareLink = await fixture.shareSecret();
    failRevealRequestsWith(cause);

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toBe(
        `The connection to ${hostOfServer()} closed before it answered, so the secret may already be deleted. Try again. If it's no longer available, ask the sender for a new link.`,
    );
});

test('a reply reveal that fails after sending says the reply may already be deleted', async () => {
    const { requestLink, secretRequestId } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');
    failRevealRequestsWith({ code: 'UND_ERR_HEADERS_TIMEOUT' });

    const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env: fixture.env });

    expect(revealed.notices).toContain('so the reply may already be deleted.');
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

    expect(shared.notices).toBe(`Couldn't reach ${hostOfServer()}. Check your internet connection and try again.`);
});
