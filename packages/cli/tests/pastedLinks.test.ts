import { requestLinkUrl, replyLinkUrl, shareLinkUrl } from '@burnpass/crypto';
import { expect, test } from 'vite-plus/test';

import { readPastedLink } from '../src/pastedLinks.ts';
import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const OTHER_ORIGIN = 'https://burnpass-link.example';
const ORIGIN = 'https://burnpass.link';
const LINK_KEY = 'A'.repeat(43);
const REPLY_KEYS = { labelKey: 'label', privateKey: 'private', manageToken: 'token' };

const test_ = setUpBurnPassTest();

const onOtherSite = (link: string) => link.replace(test_.burnPass.origin, OTHER_ORIGIN);

test.each([
    ['a share link', shareLinkUrl(ORIGIN, { secretId: 'abc123', linkKey: LINK_KEY }), 'shareLink'],
    ['a reply link', replyLinkUrl(ORIGIN, 'abc123', REPLY_KEYS), 'replyLink'],
    ['a request link', requestLinkUrl(ORIGIN, 'abc123', { labelKey: 'label', publicKey: 'public' }), 'requestLink'],
    ['a reply link with its keys cut off', `${ORIGIN}/r/abc123/reply#label`, 'incompleteReplyLink'],
    ['another page on the same site', `${ORIGIN}/about`, 'unopenableLink'],
    ['a link from another site', `${OTHER_ORIGIN}/s/abc123#${LINK_KEY}`, 'linkFromOtherSite'],
    ['an id', 'abc-123_XYZ', 'id'],
    ['an id with spaces around it', '  abc123\n', 'id'],
    ['words', 'hello there', 'notALink'],
    ['a web address that is cut short', 'https://', 'notALink'],
])('%s is read as that kind of link', (_, pastedText, expectedKind) => {
    expect(readPastedLink(pastedText, ORIGIN).kind).toBe(expectedKind);
});

test.each(['reveal', 'destroy', 'cancel'])(
    '%s refuses text that cannot be an id before looking anything up',
    async (command) => {
        const refused = await runBurnPassInTest([command, 'hello there'], { env: test_.env });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toContain("That isn't a");
        expect(test_.burnPass.requests).toEqual([]);
    },
);

test.each([
    ['reveal', 'No request with that ID is saved on this computer'],
    ['cancel', 'No request with that ID is saved on this computer'],
    ['destroy', 'No secret with that ID is saved on this computer'],
])('%s tells an id this computer does not know from text that is not an id', async (command, expectedNotice) => {
    const refused = await runBurnPassInTest([command, 'abc-123_XYZ'], { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain(expectedNotice);
});

test.each(['reveal', 'destroy'])(
    '%s refuses a share link from another site without sending a request',
    async (command) => {
        const shareLink = onOtherSite(await test_.shareSecret());
        const requestCount = test_.burnPass.requests.length;

        const refused = await runBurnPassInTest([command, shareLink], { env: test_.env });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toContain(`Invalid link. BurnPass links start with ${test_.burnPass.origin}/`);
        expect(test_.burnPass.requests).toHaveLength(requestCount);
        expect(test_.burnPass.secrets.size).toBe(1);
    },
);

test.each(['reveal', 'cancel'])(
    '%s refuses a reply link from another site without sending a request',
    async (command) => {
        const { replyLink } = await test_.requestSecret();
        const requestCount = test_.burnPass.requests.length;

        const refused = await runBurnPassInTest([command, onOtherSite(replyLink)], { env: test_.env });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toContain('Invalid link');
        expect(test_.burnPass.requests).toHaveLength(requestCount);
        expect(test_.burnPass.secretRequests.size).toBe(1);
    },
);

test('reveal refuses a request link from another site as an invalid link, not as a request', async () => {
    const { requestLink } = await test_.requestSecret();

    const refused = await runBurnPassInTest(['reveal', onOtherSite(requestLink)], { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('Invalid link');
});

test('reveal recognises a request link and tells the person to reply in a browser', async () => {
    const { requestLink } = await test_.requestSecret();
    const requestCount = test_.burnPass.requests.length;

    const refused = await runBurnPassInTest(['reveal', requestLink], { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('browser');
    expect(test_.burnPass.requests).toHaveLength(requestCount);
});

test('reveal tells a reply link with its keys cut off from a link that is not for a reply', async () => {
    const { secretRequestId } = await test_.requestSecret();

    const cutOff = await runBurnPassInTest(['reveal', `${test_.burnPass.origin}/r/${secretRequestId}/reply#label`], {
        env: test_.env,
    });
    const otherPage = await runBurnPassInTest(['reveal', `${test_.burnPass.origin}/about`], { env: test_.env });

    expect(cutOff.notices).toContain('changed or incomplete');
    expect(otherPage.notices).toContain("doesn't open a secret or a reply");
    expect(test_.burnPass.requests).toHaveLength(1);
});

test('destroy and cancel say which links they cannot use', async () => {
    const { requestLink, replyLink } = await test_.requestSecret();

    const destroyed = await runBurnPassInTest(['destroy', replyLink], { env: test_.env });
    const cancelled = await runBurnPassInTest(['cancel', requestLink], { env: test_.env });

    expect(destroyed.notices).toContain("doesn't open a secret");
    expect(cancelled.notices).toContain("isn't the one for your request");
});
