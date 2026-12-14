// Load the original project-wide env files before Next changes their base
// directory. Only runtime processes read secrets. Standalone images use ENV.
import env from '@next/env';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '../../..');
env.loadEnvConfig(root, process.argv[2] === 'dev');
process.env.DATA_DIR = resolve(root, process.env.DATA_DIR || '.');
