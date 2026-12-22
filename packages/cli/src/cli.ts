import { BURNPASS_ORIGIN } from '@burnpass/crypto';

import { CommandError } from './commandError.ts';
import { createBurnPassClient, type BurnPassClient } from './burnPassClient.ts';
import { burnPassConfigFolder, createSavedLinks, savedLinksPath, type SavedLinks } from './savedLinks.ts';
import { describeInvalidOrigin } from './inputMessages.ts';
import type { Terminal } from './terminal.ts';
import { createUnsavedTexts, type UnsavedTexts } from './unsavedTexts.ts';

export interface BurnPassConnection {
    origin: string;
    burnPass: BurnPassClient;
    savedLinks: SavedLinks;
    unsavedTexts: UnsavedTexts;
}

export interface Cli extends BurnPassConnection {
    terminal: Terminal;
}

export const createBurnPassConnection = (env: NodeJS.ProcessEnv): BurnPassConnection => {
    const origin = readOrigin(env.BURNPASS_ORIGIN ?? BURNPASS_ORIGIN);

    return {
        origin,
        burnPass: createBurnPassClient(origin),
        savedLinks: createSavedLinks(savedLinksPath(env)),
        unsavedTexts: createUnsavedTexts(burnPassConfigFolder(env)),
    };
};

export const createCli = (terminal: Terminal): Cli => {
    return { ...createBurnPassConnection(terminal.env), terminal };
};

const readOrigin = (origin: string): string => {
    if (!URL.canParse(origin)) {
        throw new CommandError(describeInvalidOrigin(origin));
    }

    return new URL(origin).origin;
};
