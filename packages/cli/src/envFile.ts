import { lstat, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseEnv } from 'node:util';

class UnquotableEnvValueError extends Error {}

export class EnvFileIncompleteError extends Error {
    constructor(readonly path: string) {
        super('The .env file may be incomplete.');
    }
}

const PLAIN_ENV_VALUE_PATTERN = /^[A-Za-z0-9_\-.:/@+=,]*$/;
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
    const lines = existingContents === '' ? [] : existingContents.replace(/\n$/, '').split('\n');
    const assignment = formatEnvAssignment(key, revealedText);
    const keyAssignmentPattern = new RegExp(`^\\s*(export\\s+)?${escapeRegExp(key)}\\s*=`);
    const hasKey = lines.some((line) => keyAssignmentPattern.test(line));
    const updatedLines = hasKey
        ? lines.map((line) => (keyAssignmentPattern.test(line) ? assignment : line))
        : [...lines, assignment];

    return `${updatedLines.join('\n')}\n`;
};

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

const formatEnvAssignment = (key: string, revealedText: string): string => {
    const isPlain = PLAIN_ENV_VALUE_PATTERN.test(revealedText);
    const quotedTexts = [
        ...(isPlain ? [revealedText] : []),
        `'${revealedText}'`,
        `"${revealedText.replace(/\n/g, '\\n')}"`,
        `\`${revealedText}\``,
    ];
    const assignment = quotedTexts
        .map((quotedText) => `${key}=${quotedText}`)
        .find((candidate) => parseEnv(candidate)[key] === revealedText);

    if (!assignment) {
        throw new UnquotableEnvValueError();
    }

    return assignment;
};

const escapeRegExp = (text: string): string => {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};
