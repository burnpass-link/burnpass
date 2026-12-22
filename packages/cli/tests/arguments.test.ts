import { expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const test_ = setUpBurnPassTest();

test.each(['reveal', 'destroy', 'cancel', 'request'])('%s with nothing after it says what to add', async (command) => {
    const refused = await runBurnPassInTest([command], { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).not.toContain('at a time');
    expect(refused.notices).not.toContain('in quotes');
});

test.each(['reveal', 'destroy', 'cancel'])('%s with two links is told it takes one at a time', async (command) => {
    const refused = await runBurnPassInTest([command, 'abc123', 'def456'], { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain(`burnpass ${command} takes one link or ID at a time.`);
});

test('request with an unquoted label is told to use quotes, and with no label is told what to say', async () => {
    const unquoted = await runBurnPassInTest(['request', 'Stripe', 'API', 'key'], { env: test_.env });
    const missing = await runBurnPassInTest(['request'], { env: test_.env });

    expect(unquoted.notices).toContain('in quotes');
    expect(missing.notices).toContain("Say what you're asking for");
    expect(test_.burnPass.requests).toEqual([]);
});

test.each([
    [['share', '--nonsense'], "There's no option --nonsense."],
    [['share', '--env'], '--env needs a value after it.'],
    [['share', 'extra'], "share doesn't take anything after it."],
    [['mcp', 'extra'], "mcp doesn't take anything after it."],
    [['share', '--env', '--file', '.env'], '--env needs a value after it.'],
    [['reveal', 'abc123', '--save-to', '--print'], '--save-to needs a value after it.'],
    [['reveal', 'abc123', '--as', '-X'], '--as needs a value after it.'],
    [['reveal', 'abc123', '--save-to', '-x'], '--save-to needs a value after it.'],
    [['reveal', '--print=yes', 'abc123'], "--print doesn't take a value."],
])('%j explains what is wrong with the arguments', async (args, expectedNotice) => {
    const refused = await runBurnPassInTest(args, { env: test_.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain(expectedNotice);
});
