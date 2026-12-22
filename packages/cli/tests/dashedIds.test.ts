import { expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

const DASHED_IDS = ['-Xk29abQ', '--k29abQ'];

test.each(DASHED_IDS)('destroy accepts the secret id %s the way share printed it', async (id) => {
    fixture.burnPass.ids.push(id);
    await fixture.shareSecret();

    const destroyed = await runBurnPassInTest(['destroy', id], { env: fixture.env });

    expect(destroyed.exitCode).toBe(0);
    expect(fixture.burnPass.secrets.size).toBe(0);
});

test.each(DASHED_IDS)('cancel accepts the request id %s the way request printed it', async (id) => {
    fixture.burnPass.ids.push(id);
    await fixture.requestSecret();

    const cancelled = await runBurnPassInTest(['cancel', id], { env: fixture.env });

    expect(cancelled.exitCode).toBe(0);
    expect(fixture.burnPass.secretRequests.size).toBe(0);
});

const REVEAL_ARGUMENTS_BY_PLACEMENT: Record<string, (id: string, envFile: string) => string[]> = {
    'with no options': (id) => [id],
    'after --print': (id) => ['--print', id],
    'before --print': (id) => [id, '--print'],
    'between --save-to and --as': (id, envFile) => ['--save-to', envFile, id, '--as', 'STRIPE_API_KEY'],
};

test.each(DASHED_IDS.flatMap((id) => Object.keys(REVEAL_ARGUMENTS_BY_PLACEMENT).map((placement) => [id, placement])))(
    'reveal accepts the request id %s %s',
    async (id, placement) => {
        fixture.burnPass.ids.push(id);
        const { requestLink } = await fixture.requestSecret();
        await fixture.replyTo(requestLink, 'sk_live_51Hx');
        const envFile = `${fixture.workDirectory}/.env`;

        const revealed = await runBurnPassInTest(['reveal', ...REVEAL_ARGUMENTS_BY_PLACEMENT[placement](id, envFile)], {
            env: fixture.env,
        });

        expect(revealed.exitCode).toBe(0);
        expect(fixture.burnPass.secretRequests.size).toBe(0);
    },
);

test.each([
    ['reveal', ['--pirnt', 'abc123']],
    ['reveal', ['abc123', '--pirnt']],
    ['destroy', ['--pirnt', 'abc123']],
    ['destroy', ['abc123', '--pirnt']],
    ['cancel', ['--pirnt', 'abc123']],
    ['cancel', ['abc123', '--pirnt']],
])('%s %j names a mistyped option and does nothing else', async (command, commandArguments) => {
    const refused = await runBurnPassInTest([command, ...commandArguments], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain("There's no option --pirnt.");
    expect(fixture.burnPass.requests).toEqual([]);
});

test('a mistyped option next to a real reply is refused and the reply is left unopened', async () => {
    const { requestLink, secretRequestId } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');
    const requestCount = fixture.burnPass.requests.length;

    const refused = await runBurnPassInTest(['reveal', secretRequestId, '--save-too', 'stolen.txt'], {
        env: fixture.env,
    });

    expect(refused.exitCode).toBe(1);
    expect(refused.copiedToClipboard).toEqual([]);
    expect(fixture.burnPass.requests).toHaveLength(requestCount);
});

test('a lone mistyped option is read as an id this computer does not know, and nothing is opened', async () => {
    const refused = await runBurnPassInTest(['reveal', '--pirnt'], { env: fixture.env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toContain("didn't make a request with that ID");
    expect(fixture.burnPass.requests).toEqual([]);
});
