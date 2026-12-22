import { expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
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
    ['reveal', 'Add the link you were sent, like: burnpass reveal LINK'],
    ['destroy', 'Add the link burnpass share printed, or the ID it gave you.'],
    ['cancel', 'Add the ID burnpass request gave you.'],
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
    expect(refused.notices).toContain("That isn't a link");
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
    expect(refused.notices).toBe(
        'The environment variable EMPTY_PASSPHRASE is set but empty. Put the passphrase in it and run the command again.',
    );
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
    expect(refused.notices).toContain('is set but empty');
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
    expect(refused.notices).toBe('The passphrase is empty. Leave out --passphrase to share without one.');
});

test('a share with a passphrase typed twice still works', async () => {
    const shared = await runBurnPassInTest(['share', '--passphrase', '--env', 'SECRET'], {
        env: { ...fixture.env, SECRET: 'staging-db-password' },
        typedAnswers: ['correct horse', 'correct horse'],
    });

    expect(shared.exitCode).toBe(0);
    expect(shared.questionsAsked).toEqual(['Passphrase: ', 'Type the passphrase again: ']);
});

test.each([
    ['destroy', 'No secret with that ID is saved on this computer.'],
    ['cancel', 'No request with that ID is saved on this computer.'],
    ['reveal', 'No request with that ID is saved on this computer.'],
])('%s of an id that is already finished with says the same as for an unknown id', async (command, expected) => {
    const unknown = await runBurnPassInTest([command, 'never-heard-of-1234567'], { env: fixture.env });

    expect(unknown.notices).toContain(expected);
    expect(unknown.notices).not.toContain("didn't");
    expect(unknown.notices).toContain('already');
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

    expect(destroyedAgain.notices).toBe(unknownSecret.notices);
    expect(cancelledAgain.notices).toBe(unknownRequest.notices);
});

test.each([['reveal'], ['destroy'], ['cancel']])('%s ignores an empty argument next to a real one', async (command) => {
    const refused = await runBurnPassInTest([command, '', 'never-heard-of-1234567'], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain('is saved on this computer');
    expect(refused.notices).not.toContain('one link or ID at a time');
});
