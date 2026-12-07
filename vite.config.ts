import { defineConfig } from 'vite-plus';

export default defineConfig({
    fmt: {
        printWidth: 120,
        tabWidth: 4,
        singleQuote: true,
        ignorePatterns: ['**/*.md'],
    },
    lint: {
        ignorePatterns: ['**/dist/**'],
        jsPlugins: [{ name: 'vite-plus', specifier: 'vite-plus/oxlint-plugin' }],
        rules: {
            'vite-plus/prefer-vite-plus-imports': 'error',
            'func-style': ['error', 'expression'],
        },
        options: { denyWarnings: true, typeAware: true, typeCheck: true },
    },
    run: {
        cache: true,
    },
});
