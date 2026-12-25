import { lstat, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';

import { readEnvEntries, type EnvEntry } from './envEntries.ts';

class UnquotableEnvValueError extends Error {}

class UnsafeEnvFileChangeError extends Error {}

export class EnvFileIncompleteError extends Error {
    constructor(readonly path: string) {
        super('The .env file may be incomplete.');
    }
}

const PLAIN_ENV_VALUE_PATTERN = /^[A-Za-z0-9_\-.:/@+=,]*$/;
const UNSAFE_IN_DOUBLE_QUOTES_PATTERN = /[$`"\\!]/;
const readEnvFileContents = (path: string): Promise<string | null> =>
    readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
            return null;
        }

        throw error;
    });

export const saveToEnvFile = async (path: string, key: string, revealedText: string): Promise<void> => {
    const existingContents = await readEnvFileContents(path);
    const updatedContents = buildEnvFileContents(existingContents ?? '', key, revealedText);

    if (existingContents === null) {
        await writeFile(path, updatedContents, { mode: 0o600 }).catch(async (error: unknown) => {
            await rm(await findFileBehindLinks(path), { force: true }).catch(() => undefined);
            throw error;
        });
        return;
    }

    await writeFile(path, updatedContents, { mode: 0o600 }).catch(async (error: unknown) => {
        const wasPutBack = await writeFile(path, existingContents).then(
            () => true,
            () => false,
        );
        const isUnchanged = wasPutBack || (await readEnvFileContents(path).catch(() => null)) === existingContents;

        throw isUnchanged ? error : new EnvFileIncompleteError(path);
    });
};

export const buildEnvFileContents = (existingContents: string, key: string, revealedText: string): string => {
    const entries = readEnvEntries(existingContents);

    if (entries === null) {
        throw new UnsafeEnvFileChangeError();
    }

    const assignment = `${key}=${quoteForEnvFile(revealedText)}`;
    const replacedEntries = entries.filter((entry) => entry.key === key);
    const updatedContents =
        replacedEntries.length > 0
            ? replaceEntries(existingContents, replacedEntries, assignment)
            : appendLine(existingContents, assignment);

    if (!isOnlyKeyChanged(existingContents, updatedContents, key, revealedText)) {
        throw new UnsafeEnvFileChangeError();
    }

    return updatedContents;
};

const replaceEntries = (contents: string, entries: EnvEntry[], assignment: string): string => {
    return entries.reduceRight(
        (updated, { start, end }) => `${updated.slice(0, start)}${assignment}${updated.slice(end)}`,
        contents,
    );
};

const appendLine = (contents: string, line: string): string => {
    const separator = contents === '' || contents.endsWith('\n') ? '' : '\n';

    return `${contents}${separator}${line}\n`;
};

const isOnlyKeyChanged = (before: string, after: string, key: string, revealedText: string): boolean => {
    const variablesBefore = readEnvVariables(before);
    const variablesAfter = readEnvVariables(after);
    const otherKeys = Object.keys({ ...variablesBefore, ...variablesAfter }).filter((name) => name !== key);

    return (
        variablesAfter[key] === revealedText &&
        otherKeys.every((name) => variablesBefore[name] === variablesAfter[name])
    );
};

const readEnvVariables = (contents: string) => parseEnv(contents.replace(/^\uFEFF/, ''));

const MAX_LINKS_TO_FOLLOW = 10;

const findFileBehindLinks = async (path: string): Promise<string> => {
    let current = path;

    for (let followed = 0; followed < MAX_LINKS_TO_FOLLOW; followed++) {
        const found = await lstat(current).catch(() => null);

        if (!found?.isSymbolicLink()) {
            return current;
        }

        current = resolve(dirname(current), await readlink(current));
    }

    return current;
};

const quoteForEnvFile = (revealedText: string): string => {
    if (PLAIN_ENV_VALUE_PATTERN.test(revealedText)) {
        return revealedText;
    }
    if (!revealedText.includes("'")) {
        return `'${revealedText}'`;
    }
    if (!UNSAFE_IN_DOUBLE_QUOTES_PATTERN.test(revealedText)) {
        return `"${revealedText}"`;
    }

    throw new UnquotableEnvValueError();
};
