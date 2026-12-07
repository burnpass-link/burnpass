export const BURNPASS_ORIGIN = 'https://burnpass.link';

export interface ShareLink {
    secretId: string;
    linkKey: string;
}

export interface RequestLinkKeys {
    labelKey: string;
    publicKey: string;
}

export interface ReplyLinkKeys {
    labelKey: string;
    privateKey: string;
    manageToken: string;
}

export interface RequestLink {
    secretRequestId: string;
    keys: RequestLinkKeys;
}

export interface ReplyLink {
    secretRequestId: string;
    keys: ReplyLinkKeys;
}

const KEY_SEPARATOR = '.';
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SHARE_LINK_PATH_PATTERN = /^\/s\/([A-Za-z0-9_-]+)$/;
const REQUEST_LINK_PATH_PATTERN = /^\/r\/([A-Za-z0-9_-]+)$/;
const REPLY_LINK_PATH_PATTERN = /^\/r\/([A-Za-z0-9_-]+)\/reply$/;

export const shareLinkUrl = (origin: string, { secretId, linkKey }: ShareLink): string => {
    return `${origin}/s/${secretId}#${linkKey}`;
};

export const readShareLink = (url: string): ShareLink | null => {
    const { pathname, hash } = new URL(url);
    const secretId = SHARE_LINK_PATH_PATTERN.exec(pathname)?.[1];
    const linkKey = hash.slice(1);

    return secretId && BASE64URL_PATTERN.test(linkKey) ? { secretId, linkKey } : null;
};

export const requestLinkUrl = (
    origin: string,
    secretRequestId: string,
    { labelKey, publicKey }: RequestLinkKeys,
): string => {
    return `${origin}/r/${secretRequestId}#${[labelKey, publicKey].join(KEY_SEPARATOR)}`;
};

export const replyLinkUrl = (
    origin: string,
    secretRequestId: string,
    { labelKey, privateKey, manageToken }: ReplyLinkKeys,
): string => {
    return `${origin}/r/${secretRequestId}/reply#${[labelKey, privateKey, manageToken].join(KEY_SEPARATOR)}`;
};

export const readRequestLinkKeys = (linkKey: string): RequestLinkKeys | null => {
    const parts = splitLinkKey(linkKey, 2);

    return parts && { labelKey: parts[0], publicKey: parts[1] };
};

export const readReplyLinkKeys = (linkKey: string): ReplyLinkKeys | null => {
    const parts = splitLinkKey(linkKey, 3);

    return parts && { labelKey: parts[0], privateKey: parts[1], manageToken: parts[2] };
};

export const readRequestLink = (url: string): RequestLink | null => {
    const { pathname, hash } = new URL(url);
    const secretRequestId = REQUEST_LINK_PATH_PATTERN.exec(pathname)?.[1];
    const keys = readRequestLinkKeys(hash.slice(1));

    return secretRequestId && keys ? { secretRequestId, keys } : null;
};

export const readReplyLink = (url: string): ReplyLink | null => {
    const { pathname, hash } = new URL(url);
    const secretRequestId = REPLY_LINK_PATH_PATTERN.exec(pathname)?.[1];
    const keys = readReplyLinkKeys(hash.slice(1));

    return secretRequestId && keys ? { secretRequestId, keys } : null;
};

const splitLinkKey = (linkKey: string, partCount: number): string[] | null => {
    const parts = linkKey.split(KEY_SEPARATOR);
    const isComplete = parts.length === partCount && parts.every((part) => BASE64URL_PATTERN.test(part));

    return isComplete ? parts : null;
};
