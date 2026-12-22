import { CommandError } from './commandError.ts';
import { createSystemClipboard, type Clipboard } from './clipboard.ts';

export interface Terminal {
    env: NodeJS.ProcessEnv;
    stdin: NodeJS.ReadableStream & { isTTY?: boolean };
    askHiddenQuestion: (question: string) => Promise<string>;
    clipboard: Clipboard;
    writeOutput: (line: string) => void;
    writeNotice: (line: string) => void;
}

const ENTER_KEYS = new Set(['\r', '\n']);
const BACKSPACE_KEYS = new Set(['\u007f', '\b']);
const CANCEL_KEYS = new Set(['\u0003', '\u0004']);

export const createProcessTerminal = (): Terminal => ({
    env: process.env,
    stdin: process.stdin,
    askHiddenQuestion,
    clipboard: createSystemClipboard(process.env),
    writeOutput: (line) => process.stdout.write(`${line}\n`),
    writeNotice: (line) => process.stderr.write(`${line}\n`),
});

const askHiddenQuestion = (question: string): Promise<string> => {
    const { stdin, stderr } = process;

    return new Promise((resolve, reject) => {
        let answer = '';

        const stopListening = () => {
            stdin.setRawMode(false);
            stdin.pause();
            stdin.off('data', readTypedKeys);
            stderr.write('\n');
        };

        const readTypedKeys = (chunk: Buffer) => {
            for (const key of chunk.toString('utf8')) {
                if (ENTER_KEYS.has(key)) {
                    stopListening();
                    resolve(answer);
                    return;
                }
                if (CANCEL_KEYS.has(key)) {
                    stopListening();
                    reject(new CommandError('Cancelled.'));
                    return;
                }
                answer = BACKSPACE_KEYS.has(key) ? answer.slice(0, -1) : answer + key;
            }
        };

        stderr.write(question);
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on('data', readTypedKeys);
    });
};
