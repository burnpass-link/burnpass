import { encryptReply, readRequestLink } from '@burnpass/crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vite-plus/test';

import { startFakeBurnPass, type FakeBurnPass } from './fakeBurnPass.ts';
import { runBurnPassInTest } from './runBurnPassInTest.ts';

export const setUpBurnPassTest = () => {
    const state = {} as { burnPass: FakeBurnPass; workDirectory: string; env: NodeJS.ProcessEnv };

    beforeEach(async () => {
        state.burnPass = await startFakeBurnPass();
        state.workDirectory = await mkdtemp(join(tmpdir(), 'burnpass-cli-'));
        state.env = {
            BURNPASS_ORIGIN: state.burnPass.origin,
            XDG_CONFIG_HOME: join(state.workDirectory, 'config'),
        };
    });

    afterEach(() => state.burnPass.stop());

    return {
        get burnPass() {
            return state.burnPass;
        },
        get workDirectory() {
            return state.workDirectory;
        },
        get env() {
            return state.env;
        },
        shareSecret: async () =>
            (await runBurnPassInTest(['share'], { env: state.env, stdin: 'staging-db-password' })).output,
        replyTo: async (requestLink: string, reply: string) => {
            const { secretRequestId, keys } = readRequestLink(requestLink)!;
            const { publicKey, ...encrypted } = await encryptReply(reply, keys.publicKey);
            state.burnPass.secretRequests.get(secretRequestId)!.reply = { ...encrypted, public_key: publicKey };
        },
        requestSecret: async () => {
            const requestLink = (await runBurnPassInTest(['request', 'Stripe API key'], { env: state.env })).output;
            const { secretRequestId } = readRequestLink(requestLink)!;
            const { secretRequests } = JSON.parse(
                await readFile(join(state.workDirectory, 'config', 'burnpass', 'links.json'), 'utf8'),
            );

            return { requestLink, secretRequestId, replyLink: secretRequests[secretRequestId].replyLink as string };
        },
    };
};
