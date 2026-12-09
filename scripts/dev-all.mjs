#!/usr/bin/env node
/**
 * Starts the separated Backend API (:4000) and Frontend UI (:3000) concurrently for local dev.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const env = {
  ...process.env,
  PATH: `${path.join(rootDir, '.tools/node/bin')}:${path.join(rootDir, 'node_modules/.bin')}:${process.env.PATH || ''}`,
  BACKEND_PORT: process.env.BACKEND_PORT || '4000',
  BACKEND_URL: process.env.BACKEND_URL || `http://127.0.0.1:${process.env.BACKEND_PORT || '4000'}`,
};

const children = [];

function launch(name, command, args, cwd) {
  const proc = spawn(command, args, {
    cwd,
    env,
    stdio: 'inherit',
  });
  proc.on('exit', (code, signal) => {
    if (code && code !== 0) {
      console.error(`[dev-all] ${name} exited with code ${code}`);
    } else if (signal) {
      console.log(`[dev-all] ${name} terminated by ${signal}`);
    }
    shutdown(code || 0);
  });
  children.push(proc);
  return proc;
}

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  setTimeout(() => process.exit(exitCode), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`🚀 Starting separated Backend (:${env.BACKEND_PORT}) + Frontend (:3000)...`);
launch('backend', 'npm', ['run', 'dev'], path.join(rootDir, 'backend'));
launch('frontend', 'npm', ['run', 'dev'], path.join(rootDir, 'frontend'));
