import { BURNPASS_ORIGIN } from '@burnpass/crypto';

import { CommandError } from './commandError.ts';
import { ApiRequestError, createBurnPassClient, type BurnPassClient } from './burnPassClient.ts';
import {
    burnPassConfigFolder,
    createSavedLinks,
    SavedLinksFileError,
    savedLinksPath,
    type SavedLinks,
} from './savedLinks.ts';
import { describeInvalidOrigin } from './inputMessages.ts';
import { describeUnexpectedError } from './serverMessages.ts';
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

export const describeFailure = (error: unknown): string => {
    if (isErrorWithOwnMessage(error)) {
        return error.message;
    }

    return describeUnexpectedError(error instanceof Error ? error.message : String(error));
};

const isErrorWithOwnMessage = (error: unknown): error is Error => {
    return error instanceof CommandError || error instanceof ApiRequestError || error instanceof SavedLinksFileError;
};

const readOrigin = (origin: string): string => {
    if (!URL.canParse(origin)) {
        throw new CommandError(describeInvalidOrigin(origin));
    }

    return new URL(origin).origin;
};
