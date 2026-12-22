import { createLinkKey, decrypt, deriveSecretKey, encrypt, readShareLink, shareLinkUrl } from '@burnpass/crypto';
import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';

import { saveToFileDestination } from '../src/revealDestination.ts';
import { CHANGED_LINK_MESSAGE } from '../src/secrets.ts';
import { createUnsavedTexts, UNSAVED_TEXT_PREFIX } from '../src/unsavedTexts.ts';
import { startFakeBurnPass, type FakeBurnPass } from './fakeBurnPass.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

let burnPass: FakeBurnPass;
let workDirectory: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
    burnPass = await startFakeBurnPass();
    workDirectory = await mkdtemp(join(tmpdir(), 'burnpass-cli-'));
    env = { BURNPASS_ORIGIN: burnPass.origin, XDG_CONFIG_HOME: join(workDirectory, 'config') };
});

afterEach(() => burnPass.stop());

const openSharedSecret = async (shareLink: string, passphrase = '') => {
    const { secretId, linkKey } = readShareLink(shareLink)!;
    const stored = burnPass.secrets.get(secretId)!;
    const { encryptionKey, passphraseProof } = await deriveSecretKey(linkKey, passphrase);

    return { plaintext: await decrypt(stored, encryptionKey), passphraseProof, stored };
};

test('a secret piped in is shared as a link that opens with its link key', async () => {
    const run = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password\n' });

    expect(run.exitCode).toBe(0);
    expect(run.output).toMatch(new RegExp(`^${burnPass.origin}/s/\\w+#[\\w-]+$`));
    expect((await openSharedSecret(run.output)).plaintext).toBe('staging-db-password');
});

test('the server never receives the secret or the link key', async () => {
    const run = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const { linkKey } = readShareLink(run.output)!;
    const stored = JSON.stringify([...burnPass.secrets.values()]);

    expect(stored).not.toContain('staging-db-password');
    expect(stored).not.toContain(linkKey);
});

test('a secret is read from one key of a .env file', async () => {
    const envFile = join(workDirectory, '.env');
    await writeFile(envFile, 'APP_NAME=demo\nDB_PASSWORD="river otter 42"\n');

    const run = await runBurnPassInTest(['share', '--file', envFile, '--key', 'DB_PASSWORD'], { env });

    expect((await openSharedSecret(run.output)).plaintext).toBe('river otter 42');
});

test('a secret is read from an environment variable', async () => {
    const run = await runBurnPassInTest(['share', '--env', 'DEPLOY_TOKEN'], {
        env: { ...env, DEPLOY_TOKEN: 'deploy-token-7781' },
    });

    expect((await openSharedSecret(run.output)).plaintext).toBe('deploy-token-7781');
});

test('a passphrase from the environment protects the secret and its proof is sent', async () => {
    const run = await runBurnPassInTest(['share', '--passphrase-env', 'SHARE_PASSPHRASE', '--expires', '1h'], {
        env: { ...env, SHARE_PASSPHRASE: 'correct horse' },
        stdin: 'staging-db-password',
    });
    const { plaintext, passphraseProof, stored } = await openSharedSecret(run.output, 'correct horse');

    expect(plaintext).toBe('staging-db-password');
    expect(stored.passphrase_proof).toBe(passphraseProof);
    expect(stored.expires_in).toBe('1h');
    await expect(openSharedSecret(run.output)).rejects.toThrow();
});

test('the key check derived from the link key is sent with the secret', async () => {
    const run = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const { stored } = await openSharedSecret(run.output);
    const { linkKey } = readShareLink(run.output)!;

    expect(stored.key_check).toBe((await deriveSecretKey(linkKey, '')).keyCheck);
});

test('an empty secret is not shared', async () => {
    const run = await runBurnPassInTest(['share'], { env, stdin: '\n' });

    expect(run.exitCode).toBe(1);
    expect(run.notices).toBe("The secret is empty, so there's nothing to share.");
    expect(burnPass.secrets.size).toBe(0);
});

test('an expiry the site does not offer is refused', async () => {
    const run = await runBurnPassInTest(['share', '--expires', '2w'], { env, stdin: 'staging-db-password' });

    expect(run.exitCode).toBe(1);
    expect(run.notices).toBe('--expires takes one of 1h, 1d, 3d, 7d.');
});

test('a shared secret is destroyed with the manage token kept on this computer', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const destroyed = await runBurnPassInTest(['destroy', shared.output], { env });
    const destroyedAgain = await runBurnPassInTest(['destroy', shared.output], { env });

    expect(destroyed.exitCode).toBe(0);
    expect(burnPass.secrets.size).toBe(0);
    expect(destroyedAgain.exitCode).toBe(1);
    expect(destroyedAgain.notices).toContain("This computer didn't share a secret with that ID");
});

test('manage tokens are kept in a file only this user can read', async () => {
    await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const { mode } = await stat(join(workDirectory, 'config', 'burnpass', 'links.json'));

    expect(mode & 0o777).toBe(0o600);
});

const shareWithPassphrase = (secret: string, passphrase: string) => {
    return runBurnPassInTest(['share', '--passphrase-env', 'SHARE_PASSPHRASE'], {
        env: { ...env, SHARE_PASSPHRASE: passphrase },
        stdin: secret,
    });
};

test('a share link is revealed into a .env file once', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'river otter 42' });
    const envFile = join(workDirectory, '.env');

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--save-to', envFile, '--as', 'DB_PASSWORD'], {
        env,
    });
    const revealedAgain = await runBurnPassInTest(['reveal', shared.output], { env });

    expect(revealed.exitCode).toBe(0);
    expect(revealed.output).toBe('');
    expect(await readFile(envFile, 'utf8')).toBe("DB_PASSWORD='river otter 42'\n");
    expect(revealedAgain.exitCode).toBe(1);
    expect(revealedAgain.notices).toContain('no longer available');
});

test('a share link with a passphrase is revealed with the passphrase from the environment', async () => {
    const shared = await shareWithPassphrase('staging-db-password', 'correct horse');

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--passphrase-env', 'REVEAL_PASSPHRASE'], {
        env: { ...env, REVEAL_PASSPHRASE: 'correct horse' },
    });

    expect(revealed.copiedToClipboard).toEqual(['staging-db-password']);
    expect(revealed.output).toBe('');
    expect(burnPass.secrets.size).toBe(0);
});

test('a wrong passphrase leaves the secret for another try', async () => {
    const shared = await shareWithPassphrase('staging-db-password', 'correct horse');

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--passphrase-env', 'REVEAL_PASSPHRASE'], {
        env: { ...env, REVEAL_PASSPHRASE: 'wrong horse' },
    });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toBe('That passphrase is incorrect.');
    expect(burnPass.secrets.size).toBe(1);
});

test('a share link with a changed link key is refused and the secret stays', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const { secretId } = readShareLink(shared.output)!;
    const changedLink = shareLinkUrl(burnPass.origin, { secretId, linkKey: createLinkKey() });

    const revealed = await runBurnPassInTest(['reveal', changedLink], { env });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toBe(CHANGED_LINK_MESSAGE);
    expect(burnPass.secrets.size).toBe(1);
});

test('a secret with a key check reveals for an older client that sends none', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const { secretId } = readShareLink(shared.output)!;

    const response = await fetch(`${burnPass.origin}/api/secrets/${secretId}/reveal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase_proof: '' }),
    });

    expect(response.status).toBe(200);
    expect(burnPass.secrets.size).toBe(0);
});

test('a share link with a passphrase is not tried when there is no way to ask for it', async () => {
    const shared = await shareWithPassphrase('staging-db-password', 'correct horse');

    const revealed = await runBurnPassInTest(['reveal', shared.output], { env });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain('This secret needs a passphrase');
    expect(burnPass.secrets.size).toBe(1);
});

test('a share link is not revealed when the file it would be saved to already exists', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const existingFile = join(workDirectory, 'password.txt');
    await writeFile(existingFile, 'keep me');

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--save-to', existingFile], { env });

    expect(revealed.exitCode).toBe(1);
    expect(burnPass.secrets.size).toBe(1);
    expect(await readFile(existingFile, 'utf8')).toBe('keep me');
});

test('a share link is not revealed when there is no clipboard and no other place to put it', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(['reveal', shared.output], { env, hasClipboard: false });

    expect(revealed.exitCode).toBe(1);
    expect(burnPass.secrets.size).toBe(1);
});

test('--save-to and --print cannot be used together', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--print', '--save-to', 'x.txt'], { env });

    expect(revealed.notices).toBe('Use either --save-to or --print, not both.');
    expect(burnPass.secrets.size).toBe(1);
});

const storeSecretWithoutKeyCheck = async (secretId: string, plaintext: string, linkKey: string, passphrase = '') => {
    const { encryptionKey, passphraseProof } = await deriveSecretKey(linkKey, passphrase);
    const encrypted = await encrypt(plaintext, encryptionKey);
    burnPass.secrets.set(secretId, {
        ...encrypted,
        passphrase_proof: passphraseProof,
        expires_in: '1d',
        manageToken: 'token',
    });
};

const damagedLinkKeys = (linkKey: string) => [linkKey.slice(0, 22), linkKey.slice(0, 32), `${linkKey}a`];

test.each([
    { passphrase: '', passphraseArguments: [] },
    { passphrase: 'correct horse', passphraseArguments: ['--passphrase-env', 'REVEAL_PASSPHRASE'] },
])(
    'a link key of the wrong length is refused before any reveal request (passphrase: "$passphrase")',
    async ({ passphrase, passphraseArguments }) => {
        const linkKey = createLinkKey();
        await storeSecretWithoutKeyCheck('olderone', 'staging-db-password', linkKey, passphrase);
        const revealWith = (key: string) =>
            runBurnPassInTest(
                [
                    'reveal',
                    shareLinkUrl(burnPass.origin, { secretId: 'olderone', linkKey: key }),
                    ...passphraseArguments,
                ],
                { env: { ...env, REVEAL_PASSPHRASE: passphrase } },
            );

        for (const damagedLinkKey of damagedLinkKeys(linkKey)) {
            const refused = await revealWith(damagedLinkKey);

            expect(refused.exitCode).toBe(1);
            expect(refused.notices).toBe(CHANGED_LINK_MESSAGE);
        }

        expect(burnPass.revealRequests).toEqual([]);
        expect(burnPass.secrets.size).toBe(1);

        const revealed = await revealWith(linkKey);

        expect(burnPass.revealRequests).toEqual(['olderone']);
        expect(revealed.exitCode).toBe(0);
        expect(revealed.copiedToClipboard).toEqual(['staging-db-password']);
    },
);

test.each([
    ['a stray full stop at the end', (linkKey: string) => `${linkKey}.`],
    ['a stray bracket at the end', (linkKey: string) => `${linkKey})`],
    ['no key after the #', () => ''],
])('a share link with %s is refused before any reveal request and the secret stays', async (_, damageLinkKey) => {
    const linkKey = createLinkKey();
    await storeSecretWithoutKeyCheck('olderone', 'staging-db-password', linkKey);
    const damagedLink = shareLinkUrl(burnPass.origin, { secretId: 'olderone', linkKey: damageLinkKey(linkKey) });

    const refused = await runBurnPassInTest(['reveal', damagedLink], { env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toBe(CHANGED_LINK_MESSAGE);
    expect(burnPass.revealRequests).toEqual([]);
    expect(burnPass.secrets.size).toBe(1);
});

test('a share link with no key and no # is refused before any reveal request', async () => {
    const linkKey = createLinkKey();
    await storeSecretWithoutKeyCheck('olderone', 'staging-db-password', linkKey);

    const refused = await runBurnPassInTest(['reveal', `${burnPass.origin}/s/olderone`], { env });

    expect(refused.exitCode).toBe(1);
    expect(refused.notices).toBe(CHANGED_LINK_MESSAGE);
    expect(burnPass.revealRequests).toEqual([]);
    expect(burnPass.secrets.size).toBe(1);
});

test('a shared secret is destroyed with a link that has a stray character in its key', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const destroyed = await runBurnPassInTest(['destroy', `${shared.output}.`], { env });

    expect(destroyed.exitCode).toBe(0);
    expect(burnPass.secrets.size).toBe(0);
});

test('a shared secret is destroyed with a link whose link key is cut off', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const { secretId, linkKey } = readShareLink(shared.output)!;
    const cutOffLink = shareLinkUrl(burnPass.origin, { secretId, linkKey: linkKey.slice(0, 22) });

    const destroyed = await runBurnPassInTest(['destroy', cutOffLink], { env });

    expect(destroyed.exitCode).toBe(0);
    expect(burnPass.secrets.size).toBe(0);
});

test('a secret stored without a key check is revealed with the right link', async () => {
    const linkKey = createLinkKey();
    await storeSecretWithoutKeyCheck('olderone', 'staging-db-password', linkKey);
    const olderLink = shareLinkUrl(burnPass.origin, { secretId: 'olderone', linkKey });

    const revealed = await runBurnPassInTest(['reveal', olderLink], { env });

    expect(revealed.exitCode).toBe(0);
    expect(revealed.copiedToClipboard).toEqual(['staging-db-password']);
    expect(burnPass.secrets.size).toBe(0);
});

test('a web address that is not a BurnPass link is not revealed', async () => {
    const revealed = await runBurnPassInTest(['reveal', 'https://example.com/somewhere#abc'], { env });

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain('Invalid link');
    expect(burnPass.requests).toEqual([]);
});

const UNQUOTABLE_SECRET = `it's "a" \`b\``;

const readUnsavedFiles = async () => {
    const directory = join(workDirectory, 'config', 'burnpass');
    const names = (await readdir(directory).catch(() => [])).filter((name) => name.startsWith(UNSAVED_TEXT_PREFIX));

    return Promise.all(
        names.map(async (name) => ({
            path: join(directory, name),
            text: await readFile(join(directory, name), 'utf8'),
            mode: (await stat(join(directory, name))).mode & 0o777,
        })),
    );
};

test.each([
    ['a folder that does not exist', ['--save-to', 'missing/secret.txt'], "doesn't exist"],
    [
        'a folder that does not exist for a .env key',
        ['--save-to', 'missing/.env', '--as', 'DB_PASSWORD'],
        "doesn't exist",
    ],
    ['a folder where a .env file should be', ['--save-to', 'a-folder', '--as', 'DB_PASSWORD'], 'is a folder'],
    ['a folder where a file should be', ['--save-to', 'a-folder'], 'is a folder'],
])('a share link is not opened when the place to save it is %s', async (_, saveArguments, expectedNotice) => {
    await mkdir(join(workDirectory, 'a-folder'));
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const [saveFlag, relativePath, ...keyArguments] = saveArguments;

    const revealed = await runBurnPassInTest(
        ['reveal', shared.output, saveFlag, join(workDirectory, relativePath), ...keyArguments],
        { env },
    );

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain(expectedNotice);
    expect(burnPass.revealRequests).toEqual([]);
    expect(burnPass.secrets.size).toBe(1);
});

test('a share link is not opened when the folder to save it in cannot be written to', async () => {
    const readOnlyFolder = join(workDirectory, 'read-only');
    await mkdir(readOnlyFolder);
    await chmod(readOnlyFolder, 0o500);
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(
        ['reveal', shared.output, '--save-to', join(readOnlyFolder, 'secret.txt')],
        {
            env,
        },
    );
    await chmod(readOnlyFolder, 0o700);

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain("Can't write to the folder");
    expect(burnPass.revealRequests).toEqual([]);
    expect(burnPass.secrets.size).toBe(1);
});

test('an opened secret that cannot be written into a .env file is kept in a private file and never printed', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: UNQUOTABLE_SECRET });
    const envFile = join(workDirectory, '.env');

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--save-to', envFile, '--as', 'DB_PASSWORD'], {
        env,
    });
    const [unsaved] = await readUnsavedFiles();

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toBe(
        `Couldn't save the secret to ${envFile}. It's been saved to ${unsaved.path} instead. Copy the secret and delete the file.`,
    );
    expect(revealed.notices).not.toContain(UNQUOTABLE_SECRET);
    expect(revealed.output).toBe('');
    expect(unsaved).toMatchObject({ text: UNQUOTABLE_SECRET, mode: 0o600 });
    expect(await stat(envFile).catch(() => null)).toBeNull();
});

test('an opened secret that cannot be copied to the clipboard is kept in a private file and never printed', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(['reveal', shared.output], { env, clipboardFails: true });
    const [unsaved] = await readUnsavedFiles();

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toBe(
        `Couldn't copy the secret to your clipboard. It's been saved to ${unsaved.path} instead. Copy the secret and delete the file.`,
    );
    expect(revealed.output).toBe('');
    expect(unsaved).toMatchObject({ text: 'staging-db-password', mode: 0o600 });
});

test('a .env file that cannot be read is left as it is and the secret is kept in a private file', async () => {
    const envFile = join(workDirectory, '.env');
    await writeFile(envFile, 'KEEP=this\n');
    await chmod(envFile, 0o200);

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: envFile, key: 'DB_PASSWORD' },
            createUnsavedTexts(join(workDirectory, 'config', 'burnpass')),
        ),
    ).rejects.toThrow("Couldn't save the secret to");
    await chmod(envFile, 0o600);

    expect(await readFile(envFile, 'utf8')).toBe('KEEP=this\n');
    expect((await readUnsavedFiles()).map(({ text }) => text)).toEqual(['staging-db-password']);
});

test('a key written into a .env file that is a link goes into the file it points to', async () => {
    const realEnvFile = join(workDirectory, 'real.env');
    const linkedEnvFile = join(workDirectory, '.env');
    await writeFile(realEnvFile, 'APP_NAME=shop\n');
    await symlink(realEnvFile, linkedEnvFile);
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(
        ['reveal', shared.output, '--save-to', linkedEnvFile, '--as', 'DB_PASSWORD'],
        {
            env,
        },
    );

    expect(revealed.exitCode).toBe(0);
    expect(await readlink(linkedEnvFile)).toBe(realEnvFile);
    expect(await readFile(realEnvFile, 'utf8')).toBe('APP_NAME=shop\nDB_PASSWORD=staging-db-password\n');
});

test('a key written into a .env file that is a link to a file that does not exist yet creates that file', async () => {
    const realEnvFile = join(workDirectory, 'real.env');
    const linkedEnvFile = join(workDirectory, '.env');
    await symlink(realEnvFile, linkedEnvFile);
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(
        ['reveal', shared.output, '--save-to', linkedEnvFile, '--as', 'DB_PASSWORD'],
        {
            env,
        },
    );

    expect(revealed.exitCode).toBe(0);
    expect(await readlink(linkedEnvFile)).toBe(realEnvFile);
    expect(await readFile(realEnvFile, 'utf8')).toBe('DB_PASSWORD=staging-db-password\n');
});

test('a key is written into a .env file that can be written to in a folder that cannot', async () => {
    const lockedFolder = join(workDirectory, 'locked');
    const envFile = join(lockedFolder, '.env');
    await mkdir(lockedFolder);
    await writeFile(envFile, 'APP_NAME=shop\n');
    await chmod(lockedFolder, 0o500);
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });

    const revealed = await runBurnPassInTest(['reveal', shared.output, '--save-to', envFile, '--as', 'DB_PASSWORD'], {
        env,
    });
    await chmod(lockedFolder, 0o700);

    expect(revealed.exitCode).toBe(0);
    expect(await readFile(envFile, 'utf8')).toBe('APP_NAME=shop\nDB_PASSWORD=staging-db-password\n');
});

test('an opened secret is still copied when the saved links cannot be updated', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: 'staging-db-password' });
    const configFolder = join(workDirectory, 'config', 'burnpass');
    await chmod(join(configFolder, 'links.json'), 0o400);
    await chmod(configFolder, 0o500);

    const revealed = await runBurnPassInTest(['reveal', shared.output], { env });
    await chmod(configFolder, 0o700);

    expect(revealed.exitCode).toBe(0);
    expect(revealed.copiedToClipboard).toEqual(['staging-db-password']);
});

test('a secret that cannot be saved or kept tells the person to ask the sender again', async () => {
    const shared = await runBurnPassInTest(['share'], { env, stdin: UNQUOTABLE_SECRET });
    const configFolder = join(workDirectory, 'config', 'burnpass');
    await chmod(configFolder, 0o500);

    const revealed = await runBurnPassInTest(
        ['reveal', shared.output, '--save-to', join(workDirectory, '.env'), '--as', 'DB_PASSWORD'],
        { env },
    );
    await chmod(configFolder, 0o700);

    expect(revealed.exitCode).toBe(1);
    expect(revealed.notices).toContain('Ask the sender');
    expect(revealed.notices).not.toContain(UNQUOTABLE_SECRET);
});
