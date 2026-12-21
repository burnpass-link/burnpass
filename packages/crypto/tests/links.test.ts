import { describe, expect, test } from 'vite-plus/test';

import {
    BURNPASS_ORIGIN,
    readReplyLink,
    readReplyLinkKeys,
    readRequestLink,
    readRequestLinkKeys,
    readShareLink,
    replyLinkUrl,
    requestLinkUrl,
    shareLinkUrl,
} from '../src/index.ts';

describe('share links', () => {
    test('carry the secret id in the path and the link key after the #', () => {
        const url = shareLinkUrl(BURNPASS_ORIGIN, { secretId: 'abc123', linkKey: 'bGluay1rZXk' });

        expect(url).toBe('https://burnpass.link/s/abc123#bGluay1rZXk');
        expect(readShareLink(url)).toEqual({ secretId: 'abc123', linkKey: 'bGluay1rZXk' });
    });

    test.each([
        ['https://burnpass.link/s/abc123#bGluay1rZXk.', 'bGluay1rZXk.'],
        ['https://burnpass.link/s/abc123#', ''],
        ['https://burnpass.link/s/abc123', ''],
    ])('are read from %s with the link key left as written for deriveSecretKey to judge', (url, linkKey) => {
        expect(readShareLink(url)).toEqual({ secretId: 'abc123', linkKey });
    });

    test.each(['https://burnpass.link/r/abc123#bGluay1rZXk', 'https://burnpass.link/'])(
        'are not read from %s',
        (url) => {
            expect(readShareLink(url)).toBeNull();
        },
    );
});

describe('request and reply links', () => {
    test('join their keys with a dot after the #', () => {
        expect(requestLinkUrl(BURNPASS_ORIGIN, 'req1', { labelKey: 'bGFiZWw', publicKey: 'cHVibGlj' })).toBe(
            'https://burnpass.link/r/req1#bGFiZWw.cHVibGlj',
        );
        expect(
            replyLinkUrl(BURNPASS_ORIGIN, 'req1', {
                labelKey: 'bGFiZWw',
                privateKey: 'cHJpdmF0ZQ',
                manageToken: 'dG9rZW4',
            }),
        ).toBe('https://burnpass.link/r/req1/reply#bGFiZWw.cHJpdmF0ZQ.dG9rZW4');
    });

    test('read back the keys they were built from', () => {
        expect(readRequestLinkKeys('bGFiZWw.cHVibGlj')).toEqual({ labelKey: 'bGFiZWw', publicKey: 'cHVibGlj' });
        expect(readReplyLinkKeys('bGFiZWw.cHJpdmF0ZQ.dG9rZW4')).toEqual({
            labelKey: 'bGFiZWw',
            privateKey: 'cHJpdmF0ZQ',
            manageToken: 'dG9rZW4',
        });
    });

    test.each(['', 'bGFiZWw', 'bGFiZWw.', 'bGFiZWw.cHVi bGlj', 'a.b.c'])(
        'are incomplete with the key "%s"',
        (linkKey) => {
            expect(readRequestLinkKeys(linkKey)).toBeNull();
        },
    );

    test('are read whole from their url', () => {
        expect(readRequestLink('https://burnpass.link/r/req1#bGFiZWw.cHVibGlj')).toEqual({
            secretRequestId: 'req1',
            keys: { labelKey: 'bGFiZWw', publicKey: 'cHVibGlj' },
        });
        expect(readReplyLink('https://burnpass.link/r/req1/reply#bGFiZWw.cHJpdmF0ZQ.dG9rZW4')).toEqual({
            secretRequestId: 'req1',
            keys: { labelKey: 'bGFiZWw', privateKey: 'cHJpdmF0ZQ', manageToken: 'dG9rZW4' },
        });
    });

    test('are not mistaken for each other', () => {
        expect(readRequestLink('https://burnpass.link/r/req1/reply#bGFiZWw.cHJpdmF0ZQ.dG9rZW4')).toBeNull();
        expect(readReplyLink('https://burnpass.link/r/req1#bGFiZWw.cHVibGlj')).toBeNull();
    });
});
