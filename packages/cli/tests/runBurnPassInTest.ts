import { Readable } from 'node:stream';

import { runBurnPass } from '../src/commands.ts';

export interface BurnPassRun {
    exitCode: number;
    output: string;
    notices: string;
    questionsAsked: string[];
    copiedToClipboard: string[];
}

export const runBurnPassInTest = async (
    args: string[],
    {
        env,
        stdin = '',
        hasClipboard = true,
        clipboardFails = false,
        typedAnswers = null,
    }: {
        env: NodeJS.ProcessEnv;
        stdin?: string;
        hasClipboard?: boolean;
        clipboardFails?: boolean;
        typedAnswers?: string[] | null;
    },
): Promise<BurnPassRun> => {
    const outputLines: string[] = [];
    const noticeLines: string[] = [];
    const copiedToClipboard: string[] = [];
    const questionsAsked: string[] = [];
    const answers = [...(typedAnswers ?? [])];
    const stdinStream = Readable.from([stdin]);

    const exitCode = await runBurnPass(args, {
        env,
        stdin: typedAnswers === null ? stdinStream : Object.assign(stdinStream, { isTTY: true }),
        askHiddenQuestion: async (question) => {
            questionsAsked.push(question);

            if (answers.length === 0) {
                throw new Error('There is no terminal in tests.');
            }

            return answers.shift()!;
        },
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

    return {
        exitCode,
        output: outputLines.join('\n'),
        notices: noticeLines.join('\n'),
        copiedToClipboard,
        questionsAsked,
    };
};
