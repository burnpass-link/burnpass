import { BURNPASS_ORIGIN } from '@burnpass/crypto';

import { createBurnPassClient, type BurnPassClient } from './burnPassClient.ts';
import { createSavedLinks, savedLinksPath, type SavedLinks } from './savedLinks.ts';
import type { Terminal } from './terminal.ts';

export interface Cli {
    origin: string;
    burnPass: BurnPassClient;
    savedLinks: SavedLinks;
    terminal: Terminal;
}

export class CommandError extends Error {}

export const createCli = (terminal: Terminal): Cli => {
    const origin = readOrigin(terminal.env.BURNPASS_ORIGIN ?? BURNPASS_ORIGIN);

    return {
        origin,
        burnPass: createBurnPassClient(origin),
        savedLinks: createSavedLinks(savedLinksPath(terminal.env)),
        terminal,
    };
};

const readOrigin = (origin: string): string => {
    if (!URL.canParse(origin))
        throw new CommandError(`BURNPASS_ORIGIN is set to ${origin}, which isn't a web address.`);

    return new URL(origin).origin;
};
