import { CommandError } from './commandError.ts';
import { describeInvalidExpiry } from './inputMessages.ts';

export const EXPIRY_OPTIONS = ['1h', '1d', '3d', '7d'] as const;

export type ExpiryOption = (typeof EXPIRY_OPTIONS)[number];

const DEFAULT_EXPIRY: ExpiryOption = '1d';

const EXPIRY_DESCRIPTION_BY_OPTION: Record<ExpiryOption, string> = {
    '1h': 'in 1 hour',
    '1d': 'in 1 day',
    '3d': 'in 3 days',
    '7d': 'in 7 days',
};

export const readExpiry = (expires: string | undefined): ExpiryOption => {
    const expiry = expires ?? DEFAULT_EXPIRY;

    if (!isExpiryOption(expiry)) {
        throw new CommandError(describeInvalidExpiry(expiry, EXPIRY_OPTIONS));
    }

    return expiry;
};

export const describeExpiry = (expiresIn: ExpiryOption): string => {
    return EXPIRY_DESCRIPTION_BY_OPTION[expiresIn];
};

const isExpiryOption = (expiry: string): expiry is ExpiryOption => {
    return (EXPIRY_OPTIONS as readonly string[]).includes(expiry);
};
