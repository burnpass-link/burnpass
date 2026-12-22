import { expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

test.each(['reveal', 'destroy', 'cancel', 'request'])('%s with nothing after it says what to add', async (command) => {
    const refused = await runBurnPassInTest([command], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).not.toContain('takes one link or ID');
    expect(refused.notices).not.toContain('in quotes');
});

test.each(['reveal', 'destroy', 'cancel'])('%s with two links is told it takes one', async (command) => {
    const refused = await runBurnPassInTest([command, 'abc123', 'def456'], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain(`${command} takes one link or ID.`);
});

test('request with an unquoted label is told to use quotes, and with no label is told what to say', async () => {
    const unquoted = await runBurnPassInTest(['request', 'Stripe', 'API', 'key'], { env: fixture.env });
    const missing = await runBurnPassInTest(['request'], { env: fixture.env });

    expect(unquoted.notices).toContain('in quotes');
    expect(missing.notices).toContain("Say what you're asking for");
    expect(fixture.burnPass.requests).toEqual([]);
});

test.each([
    [['share', '--nonsense'], 'Unknown option: --nonsense.'],
    [['share', '--env'], '--env needs a value.'],
    [['share', 'extra'], 'share takes no arguments.'],
    [['mcp', 'extra'], 'mcp takes no arguments.'],
    [['share', '--env', '--file', '.env'], '--env needs a value.'],
    [['reveal', 'abc123', '--save-to', '--print'], '--save-to needs a value.'],
    [['reveal', 'abc123', '--save-to'], '--save-to needs a value.'],
    [['reveal', 'abc123', '--as'], '--as needs a value.'],
    [['reveal', 'abc123', '--passphrase-env'], '--passphrase-env needs a value.'],
    [['reveal', 'abc123', '--save-to', '--'], '--save-to needs a value.'],
    [['reveal', '-Xk29abQ_9tLm3vW8ZcP4n', '--save-to'], '--save-to needs a value.'],
    [['reveal', '-Xk29abQ_9tLm3vW8ZcP4n', '--as'], '--as needs a value.'],
    [['reveal', 'abc123', '--as', '-X'], "--as can't take -X as a separate value. Use --as=-X."],
    [['reveal', 'abc123', '--save-to', '-x'], "--save-to can't take -x as a separate value. Use --save-to=-x."],
    [['request', 'Stripe API key', '--name', '-Bob'], "--name can't take -Bob as a separate value. Use --name=-Bob."],
    [
        ['share', '--passphrase', 'correct horse'],
        'share takes no arguments. --passphrase asks for the passphrase; use --passphrase-env NAME to read it from an environment variable.',
    ],
    [['reveal', '--print=yes', 'abc123'], "--print doesn't take a value."],
])('%j explains what is wrong with the arguments', async (args, expectedNotice) => {
    const refused = await runBurnPassInTest(args, { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain(expectedNotice);
});

test.each([
    [['share', '--file', 'x.env', '--key', ''], '--key'],
    [['share', '--file', 'x.env', '--key='], '--key'],
    [['share', '--env', ''], '--env'],
    [['share', '--file='], '--file'],
    [['share', '--expires', ''], '--expires'],
    [['share', '--env', 'HOME', '--passphrase-env', ''], '--passphrase-env'],
    [['request', 'Stripe API key', '--expires='], '--expires'],
    [['reveal', 'abc123', '--save-to', ''], '--save-to'],
    [['reveal', 'abc123', '--save-to='], '--save-to'],
    [['reveal', 'abc123', '--save-to', 'x', '--as', ''], '--as'],
    [['reveal', 'abc123', '--passphrase-env', ''], '--passphrase-env'],
    [['mcp', '--folder', ''], '--folder'],
])('%j is refused because %s is empty, before anything is sent', async (args, optionName) => {
    const refused = await runBurnPassInTest(args, { env: fixture.env, stdin: 'staging-db-password' });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toBe(`${optionName} is empty.`);
    expect(fixture.burnPass.requests).toEqual([]);
});

test.each([['--name', ''], ['--name=']])('request %s is the same as giving no name', async (...nameArguments) => {
    const requested = await runBurnPassInTest(['request', 'Stripe API key', ...nameArguments], { env: fixture.env });

    expect(requested.exitCode).toBe(0);
    expect([...fixture.burnPass.secretRequests.values()][0].requester_name_ciphertext).toBe('');
});

test('a passphrase typed after share --passphrase is never repeated', async () => {
    const refused = await runBurnPassInTest(['share', '--passphrase', 'correct-horse-battery'], { env: fixture.env });

    expect(refused.notices).not.toContain('correct-horse-battery');
});

test('an option-looking word after -- is the link or id, not an option that needs a value', async () => {
    const refused = await runBurnPassInTest(['reveal', '--', '--save-to'], { env: fixture.env });

    expect(refused.notices).toContain('No request found for --save-to.');
});
