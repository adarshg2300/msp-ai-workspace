#!/usr/bin/env node
/**
 * Starts the built Backend API (:4000) and built Frontend UI (:3000) concurrently for production/E2E.
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const backendPort = process.env.BACKEND_PORT || '4000';
const frontendPort = process.env.PORT || '3000';

const env = {
  ...process.env,
  PATH: `${path.join(rootDir, '.tools/node/bin')}:${path.join(rootDir, 'node_modules/.bin')}:${process.env.PATH || ''}`,
  BACKEND_PORT: backendPort,
  BACKEND_URL: process.env.BACKEND_URL || `http://127.0.0.1:${backendPort}`,
  PORT: frontendPort,
};

const children = [];

let shuttingDown = false;
function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(exitCode), 250);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

function waitForBackend(url, timeoutMs = 15000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
          return;
        }
        retry();
      });
      req.on('error', retry);
      req.setTimeout(1000, () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Backend did not become healthy at ${url} within ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 250);
    };
    check();
  });
}

async function main() {
  console.log(`🚀 Starting Backend API on :${backendPort}...`);
  const backend = spawn('node', ['dist/server.cjs'], {
    cwd: path.join(rootDir, 'backend'),
    env,
    stdio: 'inherit',
  });
  children.push(backend);
  backend.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[start-all] Backend exited unexpectedly with code ${code}`);
      shutdown(code || 1);
    }
  });

  await waitForBackend(`http://127.0.0.1:${backendPort}/api/health`);
  console.log(`✅ Backend healthy. Starting Frontend UI on :${frontendPort}...`);

  const frontend = spawn('npm', ['run', 'start', '--', '-H', '0.0.0.0', '-p', frontendPort], {
    cwd: path.join(rootDir, 'frontend'),
    env,
    stdio: 'inherit',
  });
  children.push(frontend);
  frontend.on('exit', (code) => {
    if (!shuttingDown) {
      console.error(`[start-all] Frontend exited unexpectedly with code ${code}`);
      shutdown(code || 1);
    }
  });
}

main().catch((err) => {
  console.error('[start-all] Failed:', err.message);
  shutdown(1);
});
