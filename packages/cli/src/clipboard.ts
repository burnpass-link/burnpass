import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

export const CLIPBOARD_CLEAR_DELAY_SECONDS = 45;

export interface Clipboard {
    isAvailable: () => Promise<boolean>;
    copyUntilCleared: (text: string) => Promise<void>;
}

interface ClipboardCommands {
    copy: string[];
    paste: string[];
}

const CLEAR_IF_UNCHANGED_SCRIPT = `
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { copy, paste } = JSON.parse(process.env.BURNPASS_CLIPBOARD_COMMANDS);
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
setTimeout(() => {
    try {
        const current = execFileSync(paste[0], paste.slice(1)).toString('utf8');
        const candidates = [current, current.replace(/\\r?\\n$/, '')];
        if (candidates.some((text) => hashOf(text) === process.env.BURNPASS_CLIPBOARD_HASH)) {
            execFileSync(copy[0], copy.slice(1), { input: '' });
        }
    } catch {}
}, Number(process.env.BURNPASS_CLIPBOARD_CLEAR_DELAY_MS));
`;

export const createSystemClipboard = (env: NodeJS.ProcessEnv): Clipboard => {
    const commands = findClipboardCommands(env);

    return {
        isAvailable: async () => {
            if (!commands) {
                return false;
            }

            const executables = await Promise.all(
                [commands.copy[0], commands.paste[0]].map((name) => isExecutableOnPath(name, env)),
            );

            return executables.every(Boolean);
        },

        copyUntilCleared: async (text) => {
            if (!commands) {
                throw new Error('There is no clipboard on this computer.');
            }

            await runWithInput(commands.copy, text);
            clearLaterIfUnchanged(commands, text, env);
        },
    };
};

const findClipboardCommands = (env: NodeJS.ProcessEnv): ClipboardCommands | null => {
    switch (process.platform) {
        case 'darwin':
            return { copy: ['pbcopy'], paste: ['pbpaste'] };
        case 'win32':
            return { copy: ['clip'], paste: ['powershell', '-NoProfile', '-Command', 'Get-Clipboard -Raw'] };
        default:
            if (env.WAYLAND_DISPLAY) {
                return { copy: ['wl-copy'], paste: ['wl-paste', '--no-newline'] };
            }
            if (env.DISPLAY) {
                return {
                    copy: ['xclip', '-selection', 'clipboard'],
                    paste: ['xclip', '-selection', 'clipboard', '-o'],
                };
            }
            return null;
    }
};

const isExecutableOnPath = async (name: string, env: NodeJS.ProcessEnv): Promise<boolean> => {
    const fileNames = process.platform === 'win32' ? [`${name}.exe`, name] : [name];
    const candidates = (env.PATH ?? '')
        .split(delimiter)
        .filter(Boolean)
        .flatMap((directory) => fileNames.map((fileName) => join(directory, fileName)));
    const checks = await Promise.all(
        candidates.map((candidate) =>
            access(candidate, constants.X_OK).then(
                () => true,
                () => false,
            ),
        ),
    );

    return checks.some(Boolean);
};

const runWithInput = ([command, ...args]: string[], input: string): Promise<void> => {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['pipe', 'ignore', 'ignore'] });

        child.on('error', reject);
        child.on('close', (exitCode) =>
            exitCode === 0 ? resolve() : reject(new Error(`${command} exited with ${exitCode}.`)),
        );
        child.stdin.end(input);
    });
};

const clearLaterIfUnchanged = (commands: ClipboardCommands, text: string, env: NodeJS.ProcessEnv): void => {
    spawn(process.execPath, ['-e', CLEAR_IF_UNCHANGED_SCRIPT], {
        detached: true,
        stdio: 'ignore',
        env: {
            ...env,
            BURNPASS_CLIPBOARD_COMMANDS: JSON.stringify(commands),
            BURNPASS_CLIPBOARD_HASH: createHash('sha256').update(text).digest('hex'),
            BURNPASS_CLIPBOARD_CLEAR_DELAY_MS: String(CLIPBOARD_CLEAR_DELAY_SECONDS * 1000),
        },
    }).unref();
};
