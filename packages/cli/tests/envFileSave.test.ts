import { execFile } from 'node:child_process';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, test } from 'vite-plus/test';

import { UNSAVED_TEXT_PREFIX } from '../src/unsavedTexts.ts';
import { setUpBurnPassTest } from './burnPassTestSetup.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

const context = setUpBurnPassTest();
const runInShell = promisify(execFile);

const envFilePath = () => join(context.workDirectory, '.env');

const saveSecretToEnvFile = async (secret: string) => {
    const shared = await runBurnPassInTest(['share'], { env: context.env, stdin: secret });

    return runBurnPassInTest(['reveal', shared.output, '--save-to', envFilePath(), '--as', 'DB_PASSWORD'], {
        env: context.env,
    });
};

const sourceEnvFile = async (): Promise<string> => {
    const { stdout } = await runInShell('bash', ['-c', 'set -a; source ./.env; printf %s "$DB_PASSWORD"'], {
        cwd: context.workDirectory,
    });

    return stdout;
};

const doesFileExist = (name: string): Promise<boolean> =>
    stat(join(context.workDirectory, name)).then(
        () => true,
        () => false,
    );

const readKeptSecret = async (): Promise<string> => {
    const configFolder = join(context.workDirectory, 'config', 'burnpass');
    const [name] = (await readdir(configFolder)).filter((found) => found.startsWith(UNSAVED_TEXT_PREFIX));

    return readFile(join(configFolder, name), 'utf8');
};

describe('a saved secret is read back by a shell as it is, and nothing in it runs', () => {
    test.each([
        ['a command in $()', '$(touch PWNED)'],
        ['a command in backticks', '`touch PWNED`'],
        ['a variable name', 'pa$HOME'],
        ['double quotes and a command', 'say "$(touch PWNED)"'],
        ['backslashes', 'C:\\new\\table\\'],
        ['an exclamation mark', 'wow!!'],
        ['several lines', 'first $(touch PWNED)\nsecond `touch PWNED`'],
        ['a single quote', "it's fine"],
        ['a single quote on several lines', "it's the first\nsecond"],
    ])('a secret with %s', async (_, secret) => {
        const saved = await saveSecretToEnvFile(secret);

        expect(saved.exitCode).toBe(0);
        expect(await sourceEnvFile()).toBe(secret);
        expect(await doesFileExist('PWNED')).toBe(false);
    });
});

test.each(['=ls', 'a:=zz', 'c2VjcmV0=='])(
    'a secret with an equals sign, %s, is quoted so zsh reads it as it is',
    async (secret) => {
        await saveSecretToEnvFile(secret);

        expect(await readFile(envFilePath(), 'utf8')).toBe(`DB_PASSWORD='${secret}'\n`);
    },
);

test('a .env file with a very long blank line is saved into without a long wait', async () => {
    const blankLine = ' '.repeat(5000);
    await writeFile(envFilePath(), `${blankLine}\nAPP_NAME=shop\n`);

    const saved = await saveSecretToEnvFile('new');

    expect(saved.exitCode).toBe(0);
    expect(await readFile(envFilePath(), 'utf8')).toBe(`${blankLine}\nAPP_NAME=shop\nDB_PASSWORD=new\n`);
});

describe('a secret no .env form can hold safely is kept in a private file instead', () => {
    test.each([
        ['a single quote and a command in $()', "it's $(touch PWNED)"],
        ['a single quote and a command in backticks', "it's `touch PWNED`"],
        ['a single quote and a variable name', "it's $HOME"],
        ['both kinds of quote', `it's "quoted"`],
        ['a single quote and a backslash', "it's a\\b"],
        ['a single quote and an exclamation mark', "it's here!"],
        ['a single quote and a command on a second line', "it's\n$(touch PWNED)"],
    ])('a secret with %s', async (_, secret) => {
        await writeFile(envFilePath(), 'APP_NAME=shop\n');

        const saved = await saveSecretToEnvFile(secret);

        expect(saved.exitCode).toBe(1);
        expect(saved.notices).toContain(`Couldn't save the secret to ${envFilePath()}. It's been saved to `);
        expect(await readFile(envFilePath(), 'utf8')).toBe('APP_NAME=shop\n');
        expect(await readKeptSecret()).toBe(secret);
        await sourceEnvFile();
        expect(await doesFileExist('PWNED')).toBe(false);
    });
});

describe('replacing a key removes the whole old entry and leaves the rest as it was', () => {
    const before = '# database\nAPP_NAME=shop\n\n';
    const after = "\n# keys\nAPI_KEY='abc' # staging\n";

    test.each([
        ['in single quotes', "DB_PASSWORD='old-first\nold-second'", 'DB_PASSWORD=new'],
        ['in double quotes', 'DB_PASSWORD="old-first\nold-second"', 'DB_PASSWORD=new'],
        ['in backticks', 'DB_PASSWORD=`old-first\nold-second`', 'DB_PASSWORD=new'],
        ['that is exported', 'export DB_PASSWORD="old-first\nold-second"', 'export DB_PASSWORD=new'],
        ['followed by a comment', 'DB_PASSWORD="old-first\nold-second" # rotate', 'DB_PASSWORD=new # rotate'],
        ['with escaped quotes on one line', 'DB_PASSWORD="old \\"x\\" old"', 'DB_PASSWORD=new'],
        ['with a quote joined onto it', "DB_PASSWORD='old'\\''old'", 'DB_PASSWORD=new'],
    ])('a value %s', async (_, oldEntry, newEntry) => {
        await writeFile(envFilePath(), `${before}${oldEntry}\n${after}`);

        const saved = await saveSecretToEnvFile('new');

        expect(saved.exitCode).toBe(0);
        expect(await readFile(envFilePath(), 'utf8')).toBe(`${before}${newEntry}\n${after}`);
    });

    test('a key that is there twice is replaced both times', async () => {
        await writeFile(envFilePath(), 'DB_PASSWORD="old\nold"\nAPP_NAME=shop\nDB_PASSWORD=older\n');

        await saveSecretToEnvFile('new');

        expect(await readFile(envFilePath(), 'utf8')).toBe('DB_PASSWORD=new\nAPP_NAME=shop\nDB_PASSWORD=new\n');
    });

    test('a line inside another value that looks like the key is left alone', async () => {
        await writeFile(envFilePath(), 'NOTES="set\nDB_PASSWORD=example\nlater"\n');

        await saveSecretToEnvFile('new');

        expect(await readFile(envFilePath(), 'utf8')).toBe(
            'NOTES="set\nDB_PASSWORD=example\nlater"\nDB_PASSWORD=new\n',
        );
    });

    test('a file with Windows line endings keeps them on the other lines', async () => {
        await writeFile(envFilePath(), 'APP_NAME=shop\r\nDB_PASSWORD=old\r\nDEBUG=1\r\n');

        await saveSecretToEnvFile('new');

        expect(await readFile(envFilePath(), 'utf8')).toBe('APP_NAME=shop\r\nDB_PASSWORD=new\r\nDEBUG=1\r\n');
    });
});

describe('a .env file that cannot be changed safely is left as it is and the secret is kept in a private file', () => {
    test.each([
        ['has an unclosed quote on the key', 'DB_PASSWORD="old-first\nold-second\n'],
        ['has an unclosed quote on another key', 'OTHER="never closed\nAPP_NAME=shop\n'],
        ['has a quoted value that only looks closed early', 'OTHER="first \\"x\\"\nsecond"\nDB_PASSWORD=old\n'],
        ['has stray apostrophes around the key', "NOTE=it's\nDB_PASSWORD=old\nOTHER=don't\n"],
        ['has a line that runs on with a backslash', 'ROOT=C:\\dir\\\nAPP_NAME=shop\n'],
        ['ends with a backslash', 'ROOT=C:\\dir\\'],
    ])('a file that %s', async (_, contents) => {
        await writeFile(envFilePath(), contents);

        const saved = await saveSecretToEnvFile('new "$(touch PWNED)');

        expect(saved.exitCode).toBe(1);
        expect(await readFile(envFilePath(), 'utf8')).toBe(contents);
        expect(await readKeptSecret()).toBe('new "$(touch PWNED)');
        await sourceEnvFile().catch(() => undefined);
        expect(await doesFileExist('PWNED')).toBe(false);
    });
});
