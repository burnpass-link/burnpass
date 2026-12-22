import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export interface SavedSecret {
    origin: string;
    manageToken: string;
    expiresAt: string;
}

export interface SavedSecretRequest {
    origin: string;
    replyLink: string;
    expiresAt: string;
}

interface SavedLinksFile {
    secrets: Record<string, SavedSecret>;
    secretRequests: Record<string, SavedSecretRequest>;
}

const EMPTY_SAVED_LINKS: SavedLinksFile = { secrets: {}, secretRequests: {} };

export const burnPassConfigFolder = (env: NodeJS.ProcessEnv): string => {
    const configDirectory = env.XDG_CONFIG_HOME || join(homedir(), '.config');

    return join(configDirectory, 'burnpass');
};

export const savedLinksPath = (env: NodeJS.ProcessEnv): string => {
    return join(burnPassConfigFolder(env), 'links.json');
};

const parseSavedLinks = (contents: string, path: string): SavedLinksFile => {
    try {
        return JSON.parse(contents) as SavedLinksFile;
    } catch {
        throw new Error(`${path} isn't valid JSON`);
    }
};

export const createSavedLinks = (path: string) => {
    const readSavedLinks = async (): Promise<SavedLinksFile> => {
        const contents = await readFile(path, 'utf8').catch(() => null);

        return contents ? parseSavedLinks(contents, path) : EMPTY_SAVED_LINKS;
    };

    const writeSavedLinks = async ({ secrets, secretRequests }: SavedLinksFile): Promise<void> => {
        const unexpired = { secrets: withoutExpired(secrets), secretRequests: withoutExpired(secretRequests) };

        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, JSON.stringify(unexpired, null, 4), { mode: 0o600 });
        await chmod(path, 0o600);
    };

    const savedLinksOfKind = <Kind extends keyof SavedLinksFile>(kind: Kind) => {
        type Saved = SavedLinksFile[Kind][string];

        return {
            save: async (id: string, saved: Saved): Promise<void> => {
                const savedLinks = await readSavedLinks();
                await writeSavedLinks({ ...savedLinks, [kind]: { ...savedLinks[kind], [id]: saved } });
            },

            find: async (id: string): Promise<Saved | null> => {
                return ((await readSavedLinks())[kind][id] as Saved | undefined) ?? null;
            },

            forget: async (id: string): Promise<void> => {
                const savedLinks = await readSavedLinks();
                const { [id]: _forgotten, ...remaining } = savedLinks[kind];
                await writeSavedLinks({ ...savedLinks, [kind]: remaining });
            },
        };
    };

    return {
        secrets: savedLinksOfKind('secrets'),
        secretRequests: savedLinksOfKind('secretRequests'),
    };
};

export type SavedLinks = ReturnType<typeof createSavedLinks>;

const withoutExpired = <Saved extends { expiresAt: string }>(
    savedById: Record<string, Saved>,
): Record<string, Saved> => {
    const now = Date.now();

    return Object.fromEntries(Object.entries(savedById).filter(([, saved]) => Date.parse(saved.expiresAt) > now));
};
