import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import waitOn from 'wait-on';
import { buildElectron } from './dev-build-electron.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function run(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
    shell: process.platform === 'win32',
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      process.exit(code);
    }
  });
  return child;
}

const vite = run('npx', ['vite']);
await waitOn({ resources: ['http://127.0.0.1:5173'], timeout: 30000 });
await buildElectron();
const electron = run('npx', ['electron', '.'], {
  VITE_DEV_SERVER_URL: 'http://127.0.0.1:5173',
});

function shutdown() {
  vite.kill();
  electron.kill();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
