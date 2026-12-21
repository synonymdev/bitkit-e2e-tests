// Resolve the same dotenv dependency as the installed WDIO CLI. Its config
// reads .env from the working directory and respects custom dotenv paths.
import { createRequire } from 'node:module';
import process from 'node:process';

const fromWdio = createRequire(import.meta.resolve('@wdio/cli'));
fromWdio('dotenv/config');
process.stdout.write(process.env.PREVIOUS_NATIVE_APP_PATH ? 'present' : 'absent');
