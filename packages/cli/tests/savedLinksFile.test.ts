import { readRequestLink } from '@burnpass/crypto';
import { chmod, lstat, mkdir, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';

import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const fixture = setUpBurnPassTest();

const configFolder = () => join(fixture.workDirectory, 'config', 'burnpass');
const savedLinksFile = () => join(configFolder(), 'links.json');
const readSavedLinksFile = async () => JSON.parse(await readFile(savedLinksFile(), 'utf8'));

const writeSavedLinksFile = async (contents: string) => {
    await mkdir(configFolder(), { recursive: true });
    await writeFile(savedLinksFile(), contents);
};

const SHARE_AND_REQUEST = [
    ['share', ['share']],
    ['request', ['request', 'Stripe API key']],
] as const;

test.each(SHARE_AND_REQUEST)(
    '%s refuses a damaged saved links file before anything is sent to the server',
    async (_, args) => {
        await writeSavedLinksFile('{"secrets":{"a":');

        const refused = await runBurnPassInTest([...args], { env: fixture.env, stdin: 'staging-db-password' });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toBe(
            `The file ${savedLinksFile()} is damaged, so BurnPass can't read your saved links.`,
        );
        expect(refused.output).toBe('');
        expect(fixture.burnPass.requests).toEqual([]);
    },
);

test.each(['', '{}', 'null', '[]', '{"secrets":{}}'])(
    'a saved links file that holds %j is refused instead of read as empty',
    async (contents) => {
        await writeSavedLinksFile(contents);

        const refused = await runBurnPassInTest(['destroy', 'abc123'], { env: fixture.env });

        expect(refused.notices).toBe(
            `The file ${savedLinksFile()} is damaged, so BurnPass can't read your saved links.`,
        );
    },
);

test.each(SHARE_AND_REQUEST)(
    '%s refuses a saved links file it cannot write to before anything is sent',
    async (_, args) => {
        await writeSavedLinksFile('{"secrets":{},"secretRequests":{}}');
        await chmod(savedLinksFile(), 0o444);

        const refused = await runBurnPassInTest([...args], { env: fixture.env, stdin: 'staging-db-password' });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toBe(
            `Can't write to ${savedLinksFile()}. Check the permissions of the file and its folder, then try again.`,
        );
        expect(fixture.burnPass.requests).toEqual([]);
    },
);

test.each(SHARE_AND_REQUEST)(
    '%s refuses a config folder that is really a file before anything is sent',
    async (_, args) => {
        await mkdir(join(fixture.workDirectory, 'config'));
        await writeFile(configFolder(), 'not a folder');

        const refused = await runBurnPassInTest([...args], { env: fixture.env, stdin: 'staging-db-password' });

        expect(refused.exitCode).toBe(1);
        expect(refused.notices).toContain(`Can't write to ${savedLinksFile()}.`);
        expect(fixture.burnPass.requests).toEqual([]);
    },
);

test.each(SHARE_AND_REQUEST)(
    '%s undoes what the server stored when the saved links file stops being writable in between',
    async (_, args) => {
        await writeSavedLinksFile('{"secrets":{},"secretRequests":{}}');
        fixture.burnPass.behaviour.beforeStoring = () => chmod(savedLinksFile(), 0o444);

        const failed = await runBurnPassInTest([...args], { env: fixture.env, stdin: 'staging-db-password' });

        expect(failed.exitCode).toBe(1);
        expect(failed.notices).toContain(`Can't write to ${savedLinksFile()}.`);
        expect(failed.output).toBe('');
        expect(fixture.burnPass.secrets.size).toBe(0);
        expect(fixture.burnPass.secretRequests.size).toBe(0);
    },
);

test('a share link still opens when the saved links file is damaged', async () => {
    const shareLink = await fixture.shareSecret();
    await writeSavedLinksFile('{"secrets":{"a":');

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.exitCode).toBe(0);
    expect(revealed.output).toBe('staging-db-password');
});

test('a reply link still opens when the saved links file is damaged', async () => {
    const { requestLink, replyLink } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');
    await writeSavedLinksFile('{"secrets":{"a":');

    const revealed = await runBurnPassInTest(['reveal', replyLink, '--print'], { env: fixture.env });

    expect(revealed.exitCode).toBe(0);
    expect(revealed.output).toBe('sk_live_51Hx');
});

test('an opened secret is forgotten from the saved links', async () => {
    const shareLink = await fixture.shareSecret();

    await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect((await readSavedLinksFile()).secrets).toEqual({});
});

test('an opened reply is forgotten from the saved links', async () => {
    const { requestLink, secretRequestId } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');

    await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env: fixture.env });

    expect((await readSavedLinksFile()).secretRequests).toEqual({});
});

test('a cancelled request is forgotten from the saved links', async () => {
    const { secretRequestId } = await fixture.requestSecret();

    await runBurnPassInTest(['cancel', secretRequestId], { env: fixture.env });

    expect((await readSavedLinksFile()).secretRequests).toEqual({});
});

test('a destroyed secret is forgotten from the saved links', async () => {
    await fixture.shareSecret();
    const [secretId] = Object.keys((await readSavedLinksFile()).secrets);

    await runBurnPassInTest(['destroy', secretId], { env: fixture.env });

    expect((await readSavedLinksFile()).secrets).toEqual({});
});

test('destroy reports success once the server deleted the secret, even if the saved entry cannot be forgotten', async () => {
    await fixture.shareSecret();
    const [secretId] = Object.keys((await readSavedLinksFile()).secrets);
    await chmod(savedLinksFile(), 0o444);

    const destroyed = await runBurnPassInTest(['destroy', secretId], { env: fixture.env });

    expect(destroyed.exitCode).toBe(0);
    expect(destroyed.notices).toBe('Your secret is deleted and the link no longer works.');
    expect(fixture.burnPass.secrets.size).toBe(0);
});

test('cancel reports success once the server deleted the request, even if the saved entry cannot be forgotten', async () => {
    const { secretRequestId } = await fixture.requestSecret();
    await chmod(savedLinksFile(), 0o444);

    const cancelled = await runBurnPassInTest(['cancel', secretRequestId], { env: fixture.env });

    expect(cancelled.exitCode).toBe(0);
    expect(cancelled.notices).toBe('Cancelled the request. Nobody can reply to the link now.');
    expect(fixture.burnPass.secretRequests.size).toBe(0);
});

test.each(['cut off', 'not json'] as const)(
    'a secret whose answer arrives %s is reported as lost, and its saved entry is forgotten',
    async (revealAnswer) => {
        const shareLink = await fixture.shareSecret();
        fixture.burnPass.behaviour.revealAnswer = revealAnswer;

        const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

        expect(revealed.exitCode).toBe(1);
        expect(revealed.notices).toBe(
            "The server's response was cut off before the full secret arrived. The secret has already been deleted from the server, so ask the sender for a new link.",
        );
        expect(revealed.output).toBe('');
        expect((await readSavedLinksFile()).secrets).toEqual({});
    },
);

test.each(['cut off', 'not json'] as const)(
    'a reply whose answer arrives %s is reported as lost, and its saved request is forgotten',
    async (revealAnswer) => {
        const { requestLink, secretRequestId } = await fixture.requestSecret();
        await fixture.replyTo(requestLink, 'sk_live_51Hx');
        fixture.burnPass.behaviour.revealAnswer = revealAnswer;

        const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env: fixture.env });

        expect(revealed.exitCode).toBe(1);
        expect(revealed.notices).toBe(
            "The server's response was cut off before the full reply arrived. The reply has already been deleted from the server, so create a new request.",
        );
        expect((await readSavedLinksFile()).secretRequests).toEqual({});
    },
);

test('eight requests made at the same time are all kept', async () => {
    const runs = await Promise.all(
        Array.from({ length: 8 }, (_, number) =>
            runBurnPassInTest(['request', `Key number ${number}`], { env: fixture.env }),
        ),
    );

    const { secretRequests } = await readSavedLinksFile();

    expect(runs.map((run) => run.exitCode)).toEqual(Array(8).fill(0));
    expect(Object.keys(secretRequests).sort()).toEqual(
        runs.map((run) => readRequestLink(run.output)!.secretRequestId).sort(),
    );
});

test('eight secrets shared at the same time are all kept', async () => {
    const runs = await Promise.all(
        Array.from({ length: 8 }, () =>
            runBurnPassInTest(['share'], { env: fixture.env, stdin: 'staging-db-password' }),
        ),
    );

    expect(runs.map((run) => run.exitCode)).toEqual(Array(8).fill(0));
    expect(Object.keys((await readSavedLinksFile()).secrets)).toHaveLength(8);
});

test('a lock left behind by a run that crashed does not block saving', async () => {
    await mkdir(configFolder(), { recursive: true });
    await writeFile(`${savedLinksFile()}.lock`, 'a run that crashed');
    const aMinuteAgo = new Date(Date.now() - 60_000);
    await utimes(`${savedLinksFile()}.lock`, aMinuteAgo, aMinuteAgo);

    const requested = await runBurnPassInTest(['request', 'Stripe API key'], { env: fixture.env });

    expect(requested.exitCode).toBe(0);
    expect(Object.keys((await readSavedLinksFile()).secretRequests)).toHaveLength(1);
});

test('a lock held by a run that is still working makes the next run wait for it', async () => {
    await mkdir(configFolder(), { recursive: true });
    await writeFile(`${savedLinksFile()}.lock`, 'a run that is still working');
    const release = setTimeout(() => void rm(`${savedLinksFile()}.lock`, { force: true }), 300);
    const startedAt = Date.now();

    const requested = await runBurnPassInTest(['request', 'Stripe API key'], { env: fixture.env });
    clearTimeout(release);

    expect(requested.exitCode).toBe(0);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
});

test('the saved links file is only readable by this user and leaves no temporary file behind', async () => {
    await fixture.requestSecret();

    expect((await stat(savedLinksFile())).mode & 0o777).toBe(0o600);
    expect(await readdir(configFolder())).toEqual(['links.json']);
});

test('the config folder made for a kept secret is private to this user', async () => {
    const shareLink = await fixture.shareSecret();
    const otherComputer = { ...fixture.env, XDG_CONFIG_HOME: join(fixture.workDirectory, 'other-config') };

    const revealed = await runBurnPassInTest(['reveal', shareLink], { env: otherComputer, clipboardFails: true });

    expect(revealed.exitCode).toBe(1);
    expect((await stat(join(fixture.workDirectory, 'other-config', 'burnpass'))).mode & 0o777).toBe(0o700);
});

test('the config folder made for saved links is private to this user', async () => {
    await fixture.shareSecret();

    expect((await stat(configFolder())).mode & 0o777).toBe(0o700);
});

test('a saved links file nobody may read says it is a permissions problem, not damage', async () => {
    await writeSavedLinksFile('{"secrets":{},"secretRequests":{}}');
    await chmod(savedLinksFile(), 0o000);

    const refused = await runBurnPassInTest(['destroy', 'abc123'], { env: fixture.env });

    expect(refused.notices).toBe(
        `Can't read ${savedLinksFile()}. Check the permissions of the file and its folder, then try again.`,
    );
});

test('a saved links file that is really a folder is called damaged', async () => {
    await mkdir(savedLinksFile(), { recursive: true });

    const refused = await runBurnPassInTest(['destroy', 'abc123'], { env: fixture.env });

    expect(refused.notices).toBe(`The file ${savedLinksFile()} is damaged, so BurnPass can't read your saved links.`);
});

test('a saved links file that is a link keeps being a link and the file it points to is updated', async () => {
    const realFile = join(fixture.workDirectory, 'real-links.json');
    await mkdir(configFolder(), { recursive: true });
    await writeFile(realFile, '{"secrets":{},"secretRequests":{}}');
    await symlink(realFile, savedLinksFile());

    await fixture.shareSecret();

    expect((await lstat(savedLinksFile())).isSymbolicLink()).toBe(true);
    expect(Object.keys(JSON.parse(await readFile(realFile, 'utf8')).secrets)).toHaveLength(1);
});

test('a reply whose connection closes before any answer says it may already be deleted and keeps the saved link', async () => {
    const { requestLink, secretRequestId } = await fixture.requestSecret();
    await fixture.replyTo(requestLink, 'sk_live_51Hx');
    fixture.burnPass.behaviour.revealAnswer = 'closed';

    const revealed = await runBurnPassInTest(['reveal', secretRequestId, '--print'], { env: fixture.env });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toBe(
        `The connection to ${new URL(fixture.burnPass.origin).host} closed before it answered, so the reply may already be deleted. Try again. If it's no longer available, create a new request.`,
    );
    expect(Object.keys((await readSavedLinksFile()).secretRequests)).toEqual([secretRequestId]);
});

test('a secret whose connection closes before any answer says it may already be deleted and keeps the saved link', async () => {
    const shareLink = await fixture.shareSecret();
    fixture.burnPass.behaviour.revealAnswer = 'closed';

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toBe(
        `The connection to ${new URL(fixture.burnPass.origin).host} closed before it answered, so the secret may already be deleted. Try again. If it's no longer available, ask the sender for a new link.`,
    );
    expect(Object.keys((await readSavedLinksFile()).secrets)).toHaveLength(1);
});

test('a server that refuses the reveal connection is still reported as unreachable', async () => {
    const shareLink = await fixture.shareSecret();
    await fixture.burnPass.stop();

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toContain(`Couldn't reach ${new URL(fixture.burnPass.origin).host}.`);
});

test.each(['cut off', 'closed', 'not json', 'missing fields'] as const)(
    'a secret answered with %s is never opened, and the secret reveal request is the only one sent',
    async (revealAnswer) => {
        const shareLink = await fixture.shareSecret();
        fixture.burnPass.behaviour.revealAnswer = revealAnswer;

        const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

        expect(revealed.exitCode).toBe(1);
        expect(revealed.output).toBe('');
        expect(fixture.burnPass.revealRequests).toHaveLength(1);
    },
);

test('a 200 answer with fields missing is reported as cut off', async () => {
    const shareLink = await fixture.shareSecret();
    fixture.burnPass.behaviour.revealAnswer = 'missing fields';

    const revealed = await runBurnPassInTest(['reveal', shareLink, '--print'], { env: fixture.env });

    expect(revealed.notices).toContain("The server's response was cut off before the full secret arrived.");
});
