import { lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vite-plus/test';

import type { CommandError } from '../src/commandError.ts';

const writes = vi.hoisted(() => ({
    outcomes: [] as ('cut' | 'fail' | 'ok')[],
    failingPathPart: '',
    unopenablePath: '',
    isKeepingTextFailing: false,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
        open: async (path: string, flags?: string, mode?: number) => {
            if (writes.unopenablePath === path) {
                throw Object.assign(new Error('Too many open files.'), { code: 'EMFILE' });
            }

            const file = await original.open(path, flags, mode);
            const isFailing = writes.failingPathPart !== '' && String(path).includes(writes.failingPathPart);

            if (isFailing) {
                file.writeFile = async () => {
                    await file.write('staging-db');
                    throw new Error('The disk stopped working.');
                };
            }

            return file;
        },
        writeFile: async (path: string, contents: string, options?: object) => {
            const isKeepingText = writes.isKeepingTextFailing && String(path).includes('unsaved-secret-');

            if (isKeepingText) {
                throw new Error('The disk stopped working.');
            }

            const isFailing = writes.failingPathPart !== '' && String(path).includes(writes.failingPathPart);

            if (!isFailing) {
                return original.writeFile(path, contents, options);
            }

            const outcome = writes.outcomes.shift() ?? 'ok';
            if (outcome === 'cut') {
                await original.writeFile(path, String(contents).slice(0, 10), options);
                throw new Error('The disk stopped working.');
            }
            if (outcome === 'fail') {
                throw new Error('The disk stopped working.');
            }

            return original.writeFile(path, contents, options);
        },
    };
});

const { saveToFileDestination } = await import('../src/revealDestination.ts');
const { createUnsavedTexts, UNSAVED_TEXT_PREFIX } = await import('../src/unsavedTexts.ts');

const OLD_ENV_FILE = 'A=1\nB=two words\nC=3\nD=four\n';

let workDirectory: string;
let envFile: string;
let configFolder: string;

beforeEach(async () => {
    workDirectory = await mkdtemp(join(tmpdir(), 'burnpass-env-'));
    envFile = join(workDirectory, '.env');
    configFolder = join(workDirectory, 'config', 'burnpass');
    writes.outcomes = [];
    writes.failingPathPart = '';
    writes.unopenablePath = '';
    writes.isKeepingTextFailing = false;
    await writeFile(envFile, OLD_ENV_FILE);
});

const saveSecret = (): Promise<void> =>
    saveToFileDestination(
        { kind: 'secret', text: 'staging-db-password' },
        { kind: 'envFile', path: envFile, key: 'DB_PASSWORD' },
        createUnsavedTexts(configFolder),
    );

const readConfigFolder = async () => {
    const names = await readdir(configFolder).catch(() => [] as string[]);

    return Promise.all(
        names.map(async (name) => ({
            name,
            text: await readFile(join(configFolder, name), 'utf8'),
            mode: (await stat(join(configFolder, name))).mode & 0o777,
        })),
    );
};

test('a .env file is changed and nothing else is written', async () => {
    await saveSecret();

    expect(await readFile(envFile, 'utf8')).toBe(`${OLD_ENV_FILE}DB_PASSWORD=staging-db-password\n`);
    expect(await readConfigFolder()).toEqual([]);
});

test('a .env file cut short by a failed write is put back, and the secret is kept', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'ok'];

    await expect(saveSecret()).rejects.toThrow("Couldn't save the secret to");

    const kept = await readConfigFolder();
    expect(await readFile(envFile, 'utf8')).toBe(OLD_ENV_FILE);
    expect(kept.map(({ name }) => name.startsWith(UNSAVED_TEXT_PREFIX))).toEqual([true]);
    expect(kept[0].text).toBe('staging-db-password');
});

test('a .env file that cannot be put back says it may be incomplete and where the secret is', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'fail'];

    const failure = await saveSecret().then(
        () => null,
        (error: Error) => error,
    );

    const kept = await readConfigFolder();
    expect(kept).toHaveLength(1);
    expect(failure?.message).toBe(
        `Couldn't save the secret to ${envFile}, and the file may be incomplete. It's been saved to ${join(configFolder, kept[0].name)} instead. Copy the secret and delete ${join(configFolder, kept[0].name)}.`,
    );
    expect(kept[0]).toMatchObject({ text: 'staging-db-password', mode: 0o600 });
    expect(await readFile(envFile, 'utf8')).toBe('A=1\nB=two ');
});

test('a .env file that did not exist is not left behind when writing it fails', async () => {
    const newEnvFile = join(workDirectory, 'new', '.env');
    await mkdir(join(workDirectory, 'new'));
    writes.failingPathPart = 'new';
    writes.outcomes = ['cut'];

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: newEnvFile, key: 'DB_PASSWORD' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect(await stat(newEnvFile).catch(() => null)).toBeNull();
});

test('an opened secret says the .env file may be incomplete when it could not be kept either', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'fail'];
    writes.isKeepingTextFailing = true;

    await expect(saveSecret()).rejects.toThrow(
        `The secret was opened but couldn't be saved, and ${envFile} may be incomplete. Ask the sender for a new link.`,
    );
});

test('an opened reply says the .env file may be incomplete when it could not be kept either', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'fail'];
    writes.isKeepingTextFailing = true;

    await expect(
        saveToFileDestination(
            { kind: 'reply', text: 'sk_live_51Hx' },
            { kind: 'envFile', path: envFile, key: 'STRIPE_API_KEY' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow(
        `The reply was opened but couldn't be saved, and ${envFile} may be incomplete. Create a new request and ask them to reply again.`,
    );
});

test('an opened secret that could not be kept after a clean put-back gets the plain lost message', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'ok'];
    writes.isKeepingTextFailing = true;

    await expect(saveSecret()).rejects.toThrow(
        "The secret was opened but couldn't be saved. Ask the sender for a new link.",
    );
});

test('a .env link to a folder that does not exist is left in place when writing fails', async () => {
    const linkedEnvFile = join(workDirectory, 'linked', '.env');
    await mkdir(join(workDirectory, 'linked'));
    await symlink(join(workDirectory, 'missing-folder', 'shared.env'), linkedEnvFile);

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: linkedEnvFile, key: 'DB_PASSWORD' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect((await lstat(linkedEnvFile)).isSymbolicLink()).toBe(true);
});

test('a file made behind a .env link is removed when writing it fails, and the link stays', async () => {
    const linkedEnvFile = join(workDirectory, 'linked', '.env');
    const targetFile = join(workDirectory, 'shared', 'shared.env');
    await mkdir(join(workDirectory, 'linked'));
    await mkdir(join(workDirectory, 'shared'));
    await symlink(targetFile, linkedEnvFile);
    writes.failingPathPart = 'linked';
    writes.outcomes = ['cut'];

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: linkedEnvFile, key: 'DB_PASSWORD' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect((await lstat(linkedEnvFile)).isSymbolicLink()).toBe(true);
    expect(await stat(targetFile).catch(() => null)).toBeNull();
});

test('a relative .env link is followed from the folder the link is in', async () => {
    const linkedEnvFile = join(workDirectory, 'linked', '.env');
    const targetFile = join(workDirectory, 'shared', 'shared.env');
    await mkdir(join(workDirectory, 'linked'));
    await mkdir(join(workDirectory, 'shared'));
    await symlink(join('..', 'shared', 'shared.env'), linkedEnvFile);
    writes.failingPathPart = 'linked';
    writes.outcomes = ['cut'];

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: linkedEnvFile, key: 'DB_PASSWORD' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect((await lstat(linkedEnvFile)).isSymbolicLink()).toBe(true);
    expect(await stat(targetFile).catch(() => null)).toBeNull();
});

test('a chain of .env links is followed to the file at the end, and every link stays', async () => {
    const firstLink = join(workDirectory, 'linked', '.env');
    const secondLink = join(workDirectory, 'linked', 'second.env');
    const targetFile = join(workDirectory, 'shared', 'final.env');
    await mkdir(join(workDirectory, 'linked'));
    await mkdir(join(workDirectory, 'shared'));
    await symlink('second.env', firstLink);
    await symlink(join('..', 'shared', 'final.env'), secondLink);
    writes.failingPathPart = 'linked';
    writes.outcomes = ['cut'];

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'envFile', path: firstLink, key: 'DB_PASSWORD' },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect((await lstat(firstLink)).isSymbolicLink()).toBe(true);
    expect((await lstat(secondLink)).isSymbolicLink()).toBe(true);
    expect(await stat(targetFile).catch(() => null)).toBeNull();
});

test('a .env file that could not be written but is exactly as it was does not say it may be incomplete', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['fail', 'fail'];

    const failure = await saveSecret().then(
        () => null,
        (error: Error) => error,
    );

    const kept = await readConfigFolder();
    expect(await readFile(envFile, 'utf8')).toBe(OLD_ENV_FILE);
    expect(failure?.message).toBe(
        `Couldn't save the secret to ${envFile}. It's been saved to ${join(configFolder, kept[0].name)} instead. Copy the secret and delete the file.`,
    );
});

test('a .env file that could not be written and could not be put back says it may be incomplete only if it changed', async () => {
    writes.failingPathPart = '.env';
    writes.outcomes = ['cut', 'fail'];

    const failure = await saveSecret().then(
        () => null,
        (error: Error) => error,
    );

    expect(await readFile(envFile, 'utf8')).not.toBe(OLD_ENV_FILE);
    expect(failure?.message).toContain('the file may be incomplete');
});

const saveReplyLosingTheKeptText = async (outcomes: ('cut' | 'fail' | 'ok')[]) => {
    writes.failingPathPart = '.env';
    writes.outcomes = outcomes;
    writes.isKeepingTextFailing = true;

    return saveToFileDestination(
        { kind: 'reply', text: 'sk_live_51Hx' },
        { kind: 'envFile', path: envFile, key: 'STRIPE_API_KEY' },
        createUnsavedTexts(configFolder),
    ).then(
        () => {
            throw new Error('The reply was saved.');
        },
        (error: unknown) => error as CommandError,
    );
};

test.each([
    ['a reply lost after a clean put-back', ['cut', 'ok'] as ('cut' | 'fail' | 'ok')[]],
    ['a reply lost with a .env file that may be incomplete', ['cut', 'fail'] as ('cut' | 'fail' | 'ok')[]],
])('%s tells an AI tool the reply is gone and to make a new request with request_secret', async (_, outcomes) => {
    const failure = await saveReplyLosingTheKeptText(outcomes);

    expect(failure.messageForMcp).toContain('request_secret');
    expect(failure.messageForMcp).not.toContain('Create a new request');
    expect(failure.message).not.toContain('request_secret');
});

test('a new plain file whose write fails halfway is removed and the secret is kept in the private file', async () => {
    const newFile = join(workDirectory, 'secret.txt');
    writes.failingPathPart = 'secret.txt';

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'file', path: newFile },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    const kept = await readConfigFolder();
    expect(await stat(newFile).catch(() => null)).toBeNull();
    expect(kept.map(({ text }) => text)).toEqual(['staging-db-password']);
});

test('a plain file that already exists is never removed when saving to it is refused', async () => {
    const existingFile = join(workDirectory, 'secret.txt');
    await writeFile(existingFile, 'keep me');

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'file', path: existingFile },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow();

    expect(await readFile(existingFile, 'utf8')).toBe('keep me');
});

test('a file that could not be opened is never removed', async () => {
    const existingFile = join(workDirectory, 'secret.txt');
    await writeFile(existingFile, 'keep me');
    writes.unopenablePath = existingFile;

    await expect(
        saveToFileDestination(
            { kind: 'secret', text: 'staging-db-password' },
            { kind: 'file', path: existingFile },
            createUnsavedTexts(configFolder),
        ),
    ).rejects.toThrow("Couldn't save the secret to");

    expect(await readFile(existingFile, 'utf8')).toBe('keep me');
});

test('a new plain file and a new .env file are created readable only by their owner', async () => {
    const newFile = join(workDirectory, 'secret.txt');
    const newEnvFile = join(workDirectory, 'new.env');
    const unsavedTexts = createUnsavedTexts(configFolder);

    await saveToFileDestination({ kind: 'secret', text: 'one' }, { kind: 'file', path: newFile }, unsavedTexts);
    await saveToFileDestination(
        { kind: 'secret', text: 'two' },
        { kind: 'envFile', path: newEnvFile, key: 'K' },
        unsavedTexts,
    );

    expect([(await stat(newFile)).mode & 0o777, (await stat(newEnvFile)).mode & 0o777]).toEqual([0o600, 0o600]);
});
