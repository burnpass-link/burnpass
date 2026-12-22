import { BURNPASS_ORIGIN } from '@burnpass/crypto';

import {
    ApiRequestError,
    createBurnPassClient,
    UnreachableServerError,
    type BurnPassClient,
} from './burnPassClient.ts';
import { burnPassConfigFolder, createSavedLinks, savedLinksPath, type SavedLinks } from './savedLinks.ts';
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

export class CommandError extends Error {}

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

export const describeFailure = (error: unknown): string => {
    if (error instanceof CommandError || error instanceof ApiRequestError || error instanceof UnreachableServerError) {
        return error.message;
    }

    const unexpectedMessage = error instanceof Error ? error.message : String(error);

    return `Something went wrong: ${unexpectedMessage.replace(/\.$/, '')}. Try again.`;
};

const readOrigin = (origin: string): string => {
    if (!URL.canParse(origin)) {
        throw new CommandError(
            `BURNPASS_ORIGIN is set to ${origin}, which isn't a web address. Set it to something like https://burnpass.link, or remove it.`,
        );
    }

    return new URL(origin).origin;
};
