export interface EnvEntry {
    key: string;
    start: number;
    end: number;
}

const ENTRY_START_PATTERN = /(?![^\S\n]*#)([^\S\n]*(?:export[^\S\n]+)?)([^\n=]*)=/y;
const LEADING_SPACES_PATTERN = /^[^\S\n]*/;
const SPACE_PATTERN = /[^\S\n]/;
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

        entries.push({ key: key.trimEnd(), start: lineStart + prefix.length, end });
        lineStart = findLineEnd(contents, end) + 1;
    }

    return entries;
};

const findEntryEnd = (contents: string, valueStart: number): number | null => {
    const quoteStart = valueStart + LEADING_SPACES_PATTERN.exec(contents.slice(valueStart))![0].length;
    let openQuote: string | null = null;
    let openedAt = valueStart;
    let index = valueStart;

    for (; index < contents.length; index++) {
        const character = contents[index];

        if (character === '\n') {
            if (openQuote === null) {
                break;
            }

            const runsOnToItsClosingQuote =
                openedAt === quoteStart && contents.indexOf(openQuote, quoteStart + 1) > index;

            if (!runsOnToItsClosingQuote) {
                return null;
            }
        } else if (character === '\\' && openQuote === null && (contents[index + 1] ?? '\n') === '\n') {
            return null;
        } else if (character === '\\' && openQuote !== "'" && contents[index + 1] !== '\n') {
            index++;
        } else if (character === openQuote) {
            openQuote = null;
        } else if (openQuote === null && QUOTES.includes(character)) {
            openQuote = character;
            openedAt = index;
        } else if (openQuote === null && character === '#' && SPACE_PATTERN.test(contents[index - 1])) {
            break;
        }
    }

    return openQuote === null ? valueStart + contents.slice(valueStart, index).trimEnd().length : null;
};

const findLineEnd = (contents: string, from: number): number => {
    const newline = contents.indexOf('\n', from);

    return newline === -1 ? contents.length : newline;
};
