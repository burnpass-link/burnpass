import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { startFakeBurnPass } from './fakeBurnPass.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

const BLANK_LABEL_NOTICE = `Say what you're asking for, like: burnpass request "Stripe API key"`;

test.each([[''], ['   ']])('request %j is refused before anything is sent', async (label) => {
    const refused = await runBurnPassInTest(['request', label], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toBe(BLANK_LABEL_NOTICE);
    expect(fixture.burnPass.requests).toEqual([]);
});

test.each([
    ['reveal', 'reveal needs a link or ID.'],
    ['destroy', 'destroy needs a link or ID.'],
    ['cancel', 'cancel needs a link or ID.'],
])('%s with an empty or blank argument acts as if nothing was given', async (command, expectedNotice) => {
    for (const blank of ['', '  ']) {
        const refused = await runBurnPassInTest([command, blank], { env: fixture.env });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toBe(expectedNotice);
    }
    expect(fixture.burnPass.requests).toEqual([]);
});

test.each([['reveal'], ['destroy'], ['cancel']])('%s - does not treat a lone dash as an id', async (command) => {
    const refused = await runBurnPassInTest([command, '-'], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('Not a valid link or ID.');
    expect(fixture.burnPass.requests).toEqual([]);
});

test.each([['share'], ['destroy'], ['request'], ['reveal'], ['cancel'], ['mcp']])(
    '%s shows the help for --help and -h',
    async (command) => {
        const help = await runBurnPassInTest(['help'], { env: fixture.env });

        for (const word of ['--help', '-h']) {
            const shown = await runBurnPassInTest([command, word], { env: fixture.env });

            expect(shown.exitCode).toBe(0);
            expect(shown.output).toBe(help.output);
        }
        expect(fixture.burnPass.requests).toEqual([]);
    },
);

test('--help after other words still shows the help, and a dashed id still opens', async () => {
    const help = await runBurnPassInTest(['help'], { env: fixture.env });

    const shown = await runBurnPassInTest(['reveal', 'abc123', '--print', '--help'], { env: fixture.env });

    expect(shown.output).toBe(help.output);
    expect(fixture.burnPass.requests).toEqual([]);
});

test('a share with an empty passphrase variable is refused and nothing is sent', async () => {
    const refused = await runBurnPassInTest(['share', '--passphrase-env', 'EMPTY_PASSPHRASE'], {
        env: { ...fixture.env, EMPTY_PASSPHRASE: '' },
        stdin: 'staging-db-password',
    });

    expect(refused.exitCode).toBe(1);
    expect(refused.output).toBe('');
    expect(refused.notices).toBe('The environment variable EMPTY_PASSPHRASE is empty.');
    expect(fixture.burnPass.requests).toEqual([]);
});

test('a reveal with an empty passphrase variable is refused and the secret stays', async () => {
    const shared = await runBurnPassInTest(['share', '--passphrase-env', 'SHARE_PASSPHRASE'], {
        env: { ...fixture.env, SHARE_PASSPHRASE: 'correct horse' },
        stdin: 'staging-db-password',
    });
    const requestCount = fixture.burnPass.requests.length;

    const refused = await runBurnPassInTest(
        ['reveal', shared.output, '--passphrase-env', 'EMPTY_PASSPHRASE', '--print'],
        {
            env: { ...fixture.env, EMPTY_PASSPHRASE: '' },
        },
    );
    const opened = await runBurnPassInTest(
        ['reveal', shared.output, '--passphrase-env', 'SHARE_PASSPHRASE', '--print'],
        {
            env: { ...fixture.env, SHARE_PASSPHRASE: 'correct horse' },
        },
    );

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('is empty.');
    expect(fixture.burnPass.requests.slice(requestCount)).not.toContain(expect.stringContaining('POST /api/secrets/'));
    expect(opened.output).toBe('staging-db-password');
});

test('an empty first passphrase is refused before the person is asked to type it again', async () => {
    const refused = await runBurnPassInTest(['share', '--passphrase', '--env', 'SECRET'], {
        env: { ...fixture.env, SECRET: 'staging-db-password' },
        typedAnswers: ['', ''],
    });

    expect(refused.exitCode).toBe(1);
    expect(refused.questionsAsked).toEqual(['Passphrase: ']);
    expect(refused.notices).toBe('The passphrase is empty.');
});

test('a share with a passphrase typed twice still works', async () => {
    const shared = await runBurnPassInTest(['share', '--passphrase', '--env', 'SECRET'], {
        env: { ...fixture.env, SECRET: 'staging-db-password' },
        typedAnswers: ['correct horse', 'correct horse'],
    });

    expect(shared.exitCode).toBe(0);
    expect(shared.questionsAsked).toEqual(['Passphrase: ', 'Type the passphrase again: ']);
});

test('a secret that was destroyed and a request that was cancelled are answered like unknown ids', async () => {
    const shareLink = await fixture.shareSecret();
    const { secretRequestId } = await fixture.requestSecret();
    const secretId = shareLink.split('/s/')[1].split('#')[0];
    await runBurnPassInTest(['destroy', secretId], { env: fixture.env });
    await runBurnPassInTest(['cancel', secretRequestId], { env: fixture.env });

    const destroyedAgain = await runBurnPassInTest(['destroy', secretId], { env: fixture.env });
    const cancelledAgain = await runBurnPassInTest(['cancel', secretRequestId], { env: fixture.env });
    const unknownSecret = await runBurnPassInTest(['destroy', 'never-heard-of-1234567'], { env: fixture.env });
    const unknownRequest = await runBurnPassInTest(['cancel', 'never-heard-of-1234567'], { env: fixture.env });

    expect(destroyedAgain.notices).toBe(unknownSecret.notices.replace('never-heard-of-1234567', secretId));
    expect(cancelledAgain.notices).toBe(unknownRequest.notices.replace('never-heard-of-1234567', secretRequestId));
});

test.each([['reveal'], ['destroy'], ['cancel']])('%s ignores an empty argument next to a real one', async (command) => {
    const refused = await runBurnPassInTest([command, '', 'never-heard-of-1234567'], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('No ');
    expect(refused.notices).not.toContain('takes one link or ID');
});

test('a secret the server no longer has says it may have been opened, apart from an id that is not saved here', async () => {
    const shareLink = await fixture.shareSecret();
    const secretId = shareLink.split('/s/')[1].split('#')[0];
    fixture.burnPass.secrets.delete(secretId);

    const gone = await runBurnPassInTest(['destroy', shareLink], { env: fixture.env });
    const unknown = await runBurnPassInTest(['destroy', 'never-heard-of-1234567'], { env: fixture.env });

    expect(gone.exitCode).toBe(1);
    expect(gone.notices).toBe(`Secret ${secretId} is already gone. It may have been opened or expired.`);
    expect(gone.notices).not.toContain('#');
    expect(unknown.notices).toBe('No secret found for never-heard-of-1234567.');
});

test('a request the server no longer has is answered as not found, with only the id shown', async () => {
    const { secretRequestId, replyLink } = await fixture.requestSecret();
    fixture.burnPass.secretRequests.delete(secretRequestId);

    const cancelled = await runBurnPassInTest(['cancel', replyLink], { env: fixture.env });

    expect(cancelled.notices).toBe(`No request found for ${secretRequestId}.`);
});

test('a file that does not exist is told apart from one that cannot be read', async () => {
    const missing = join(fixture.workDirectory, 'missing.txt');
    const folder = join(fixture.workDirectory, 'a-folder');
    await mkdir(folder);

    const notFound = await runBurnPassInTest(['share', '--file', missing], { env: fixture.env });
    const unreadable = await runBurnPassInTest(['share', '--file', folder], { env: fixture.env });

    expect(notFound.notices).toBe(`No file found at ${missing}.`);
    expect(unreadable.notices).toBe(`Can't read ${folder}.`);
    expect(fixture.burnPass.requests).toEqual([]);
});

test('an unexpected error never shows a link key, a manage token or a fragment', async () => {
    const linkKey = 'k29abQ_9tLm3vW8ZcP4nXr7YdE1uHs6JfG0oIqA2wBc';
    vi.stubGlobal('fetch', () => {
        throw new TypeError(`Bad address https://burnpass.link/s/abc#${linkKey} with token ${linkKey}`);
    });

    const failed = await runBurnPassInTest(['share'], { env: fixture.env, stdin: 'staging-db-password' });
    vi.unstubAllGlobals();

    expect(failed.exitCode).toBe(1);
    expect(failed.notices.startsWith('Unexpected error: ')).toBe(true);
    expect(failed.notices).not.toContain(linkKey);
    expect(failed.notices).not.toContain('#');
});

test('a share link for a secret this computer never shared shows only its id, never the key after the #', async () => {
    const otherComputerLink = `${fixture.burnPass.origin}/s/never-heard-of-1234567#k29abQ_9tLm3vW8ZcP4nXr7YdE1uHs6JfG0oIqA2wBc`;

    const refused = await runBurnPassInTest(['destroy', otherComputerLink], { env: fixture.env });

    expect(refused.notices).toBe('No secret found for never-heard-of-1234567.');
});

test('a secret saved for another website is not found, and its manage token is sent nowhere', async () => {
    const shareLink = await fixture.shareSecret();
    const secretId = shareLink.split('/s/')[1].split('#')[0];
    const otherWebsite = await startFakeBurnPass();

    const destroyed = await runBurnPassInTest(['destroy', secretId], {
        env: { ...fixture.env, BURNPASS_ORIGIN: otherWebsite.origin },
    });
    await otherWebsite.stop();

    expect(destroyed.notices).toBe(`No secret found for ${secretId}.`);
    expect(otherWebsite.requests).toEqual([]);
    expect(fixture.burnPass.secrets.has(secretId)).toBe(true);
});

test.each([['reveal'], ['cancel']])(
    'a secret request saved for another website is not found by %s, and nothing is sent to that website',
    async (command) => {
        const { secretRequestId } = await fixture.requestSecret();
        const otherWebsite = await startFakeBurnPass();

        const refused = await runBurnPassInTest(
            command === 'reveal' ? [command, secretRequestId, '--print'] : [command, secretRequestId],
            { env: { ...fixture.env, BURNPASS_ORIGIN: otherWebsite.origin } },
        );
        await otherWebsite.stop();

        expect(refused.notices).toBe(`No request found for ${secretRequestId}.`);
        expect(otherWebsite.requests).toEqual([]);
        expect(fixture.burnPass.secretRequests.has(secretRequestId)).toBe(true);
    },
);

test('a path that is too long to be a file name is refused before the secret is opened', async () => {
    const shareLink = await fixture.shareSecret();

    const refused = await runBurnPassInTest(['reveal', shareLink, '--save-to', 'a'.repeat(400)], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(fixture.burnPass.revealRequests).toEqual([]);
    expect(fixture.burnPass.secrets.size).toBe(1);
});

test('the website address is read the same whatever its capitals or leading zeros', async () => {
    const shareLink = await fixture.shareSecret();
    const secretId = shareLink.split('/s/')[1].split('#')[0];
    const shouting = fixture.burnPass.origin.replace('http://', 'HTTP://').replace(/:(\d+)$/, ':0$1');

    const destroyed = await runBurnPassInTest(['destroy', secretId], {
        env: { ...fixture.env, BURNPASS_ORIGIN: shouting },
    });

    expect(destroyed.exitCode).toBe(0);
    expect(fixture.burnPass.secrets.size).toBe(0);
});

const failShareWith = async (message: string) => {
    vi.stubGlobal('fetch', () => {
        throw new TypeError(message);
    });

    const failed = await runBurnPassInTest(['share'], { env: fixture.env, stdin: 'staging-db-password' });
    vi.unstubAllGlobals();

    return failed;
};

test('an unexpected error shows only its first line', async () => {
    const failed = await failShareWith('first line\nsecond line with staging-db-password');

    expect(failed.notices).toBe('Unexpected error: first line');
});

test('an unexpected error is cut to a limit', async () => {
    const failed = await failShareWith('word '.repeat(60));

    expect(failed.notices).toHaveLength('Unexpected error: '.length + 200);
});
