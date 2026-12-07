#!/usr/bin/env node
import { runBurnPass } from './commands.ts';
import { createProcessTerminal } from './terminal.ts';

process.exitCode = await runBurnPass(process.argv.slice(2), createProcessTerminal());
