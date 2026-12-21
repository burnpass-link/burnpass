import { Readable } from 'node:stream';

import { runBurnPass } from '../src/commands.ts';

export interface BurnPassRun {
    exitCode: number;
    output: string;
    notices: string;
    copiedToClipboard: string[];
}

export const runBurnPassInTest = async (
    args: string[],
    {
        env,
        stdin = '',
        hasClipboard = true,
        clipboardFails = false,
    }: { env: NodeJS.ProcessEnv; stdin?: string; hasClipboard?: boolean; clipboardFails?: boolean },
): Promise<BurnPassRun> => {
    const outputLines: string[] = [];
    const noticeLines: string[] = [];
    const copiedToClipboard: string[] = [];

    const exitCode = await runBurnPass(args, {
        env,
        stdin: Readable.from([stdin]),
        askHiddenQuestion: () => Promise.reject(new Error('There is no terminal in tests.')),
        clipboard: {
            isAvailable: async () => hasClipboard,
            copyUntilCleared: async (text) => {
                if (clipboardFails) {
                    throw new Error('The clipboard stopped working.');
                }
                copiedToClipboard.push(text);
            },
        },
        writeOutput: (line) => outputLines.push(line),
        writeNotice: (line) => noticeLines.push(line),
    });

    return { exitCode, output: outputLines.join('\n'), notices: noticeLines.join('\n'), copiedToClipboard };
};
