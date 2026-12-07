import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite-plus';

export default defineConfig({
    pack: {
        entry: ['src/bin.ts'],
        dts: false,
    },
    test: {
        alias: {
            '@burnpass/crypto': fileURLToPath(new URL('../crypto/src/index.ts', import.meta.url)),
        },
    },
});
