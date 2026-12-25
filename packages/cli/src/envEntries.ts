export interface EnvEntry {
    key: string;
    start: number;
    end: number;
}

const ENTRY_START_PATTERN = /(?![^\S\n]*#)([^\S\n]*(?:export[^\S\n]+)?)([^\n=]*?)[^\S\n]*=/y;
const SPACES_PATTERN = /[^\S\n]*/y;
const TRAILING_COMMENT_PATTERN = /([^\S\n]+#.*)?[^\S\n]*$/;
const BLANK_OR_COMMENT_PATTERN = /^([^\S\n]+#.*)?[^\S\n]*$/;
const QUOTES = ["'", '"', '`'];

export const readEnvEntries = (contents: string): EnvEntry[] | null => {
    const entries: EnvEntry[] = [];
    let lineStart = 0;

    while (lineStart < contents.length) {
        ENTRY_START_PATTERN.lastIndex = lineStart;
        const found = ENTRY_START_PATTERN.exec(contents);

        if (!found) {
            lineStart = findLineEnd(contents, lineStart) + 1;
            continue;
        }

        const [matched, prefix, key] = found;
        const end = findEntryEnd(contents, lineStart + matched.length);

        if (end === null) {
            return null;
        }

        entries.push({ key, start: lineStart + prefix.length, end });
        lineStart = findLineEnd(contents, end) + 1;
    }

    return entries;
};

const findEntryEnd = (contents: string, valueStart: number): number | null => {
    SPACES_PATTERN.lastIndex = valueStart;
    const quoteStart = valueStart + SPACES_PATTERN.exec(contents)![0].length;

    return QUOTES.includes(contents[quoteStart])
        ? findQuotedEntryEnd(contents, quoteStart)
        : findUnquotedEntryEnd(contents, valueStart);
};

const findUnquotedEntryEnd = (contents: string, valueStart: number): number | null => {
    const line = contents.slice(valueStart, findLineEnd(contents, valueStart));
    const value = line.slice(0, line.search(TRAILING_COMMENT_PATTERN));

    return leavesQuoteOpen(value) ? null : valueStart + value.length;
};

const findQuotedEntryEnd = (contents: string, quoteStart: number): number | null => {
    const quote = contents[quoteStart];
    const nodeClosingQuote = contents.indexOf(quote, quoteStart + 1);
    const shellClosingQuote = quote === "'" ? nodeClosingQuote : findUnescapedQuote(contents, quote, quoteStart + 1);
    const isClosingQuoteCertain =
        nodeClosingQuote !== -1 &&
        shellClosingQuote !== -1 &&
        !contents.slice(nodeClosingQuote, shellClosingQuote).includes('\n');

    if (!isClosingQuoteCertain) {
        return null;
    }

    const lineEnd = findLineEnd(contents, shellClosingQuote);
    const rest = contents.slice(shellClosingQuote + 1, lineEnd);

    if (BLANK_OR_COMMENT_PATTERN.test(rest)) {
        return shellClosingQuote + 1;
    }

    return leavesQuoteOpen(rest) ? null : lineEnd - (rest.endsWith('\r') ? 1 : 0);
};

const leavesQuoteOpen = (text: string): boolean => {
    let openQuote: string | null = null;

    for (let index = 0; index < text.length; index++) {
        const character = text[index];

        if (character === '\\' && openQuote !== "'") {
            index++;
        } else if (character === openQuote) {
            openQuote = null;
        } else if (openQuote === null && QUOTES.includes(character)) {
            openQuote = character;
        }
    }

    return openQuote !== null;
};

const findUnescapedQuote = (contents: string, quote: string, from: number): number => {
    for (let index = from; index < contents.length; index++) {
        if (contents[index] === '\\') {
            index++;
        } else if (contents[index] === quote) {
            return index;
        }
    }

    return -1;
};

const findLineEnd = (contents: string, from: number): number => {
    const newline = contents.indexOf('\n', from);

    return newline === -1 ? contents.length : newline;
};
