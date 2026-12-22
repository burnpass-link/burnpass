import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, test, vi } from 'vite-plus/test';

const writes = vi.hoisted(() => ({
    outcomes: [] as ('cut' | 'fail' | 'ok')[],
    failingPathPart: '',
    isKeepingTextFailing: false,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
    const original = await importOriginal<typeof import('node:fs/promises')>();

    return {
        ...original,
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
        `Couldn't save the secret to ${envFile}, and the file may be incomplete. The secret has been saved to ${join(configFolder, kept[0].name)} instead. Copy it, then delete ${join(configFolder, kept[0].name)}.`,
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
