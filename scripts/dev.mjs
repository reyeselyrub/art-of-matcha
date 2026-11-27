#!/usr/bin/env node
/**
 * Single-command local development runner for Art of Matcha.
 *
 * Starts both the Cloudflare Worker API (wrangler dev) and the React + Vite frontend
 * in one terminal, waiting for /api/health readiness before starting Vite so the
 * storefront never hits startup proxy connection errors.
 *
 * Modes:
 *   npm run dev          -> Zero-credential Portfolio Demo mode (wrangler dev --env demo + Vite)
 *   npm run dev:sandbox  -> Private local Square Sandbox mode (wrangler dev + Vite; reads .dev.vars)
 *
 * Independent commands remain available for debugging:
 *   npm run dev:frontend -> Vite frontend only
 *   npm run dev:api      -> Private Sandbox Worker only
 *   npm run dev:api:demo -> Demo Worker only
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const USE_COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

const args = new Set(process.argv.slice(2));
const SANDBOX_MODE = args.has('--sandbox') || process.env.AOM_DEV_MODE === 'sandbox';

const API_HOST = '127.0.0.1';
const REQUESTED_API_PORT = Number(process.env.API_PORT || 8787);
const REQUESTED_WEB_PORT = Number(process.env.PORT || 5173);
const READINESS_TIMEOUT_MS = 45_000;
const POLL_INTERVAL_MS = 250;

const color = {
  api: (s) => (USE_COLOR ? `\x1b[36m${s}\x1b[0m` : s),
  web: (s) => (USE_COLOR ? `\x1b[32m${s}\x1b[0m` : s),
  dev: (s) => (USE_COLOR ? `\x1b[35m${s}\x1b[0m` : s),
  dim: (s) => (USE_COLOR ? `\x1b[2m${s}\x1b[0m` : s),
  err: (s) => (USE_COLOR ? `\x1b[31m${s}\x1b[0m` : s),
  bold: (s) => (USE_COLOR ? `\x1b[1m${s}\x1b[0m` : s),
};

function logDev(msg) {
  console.log(`${color.dev('[dev]')} ${msg}`);
}

function logErr(msg) {
  console.error(`${color.err('[dev]')} ${msg}`);
}

function resolveBin(pkgName, relBin) {
  const full = path.join(ROOT, 'node_modules', pkgName, relBin);
  if (!fs.existsSync(full)) {
    logErr(`Missing local binary: ${full}`);
    logErr('Run "npm ci" first to install project dependencies.');
    process.exit(1);
  }
  return full;
}

function pipePrefixed(stream, prefix, target) {
  if (!stream) return;
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  rl.on('line', (line) => {
    target.write(`${prefix} ${line}\n`);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function terminateChildTree(child) {
  if (!child || child.pid == null || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (IS_WIN) {
    // Kill entire process tree (wrangler spawns workerd.exe) so ports 8787/5173 are released immediately.
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited child
      }
    }
    return;
  }
  // On POSIX (macOS/Linux), each child is spawned as its own process group leader (detached: true).
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore already-exited child
    }
  }
}

function forceKillPosixGroup(child) {
  if (IS_WIN || !child || child.pid == null || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already exited
  }
}

function spawnNodeScript(scriptPath, scriptArgs, extraEnv = {}) {
  return spawn(process.execPath, [scriptPath, ...scriptArgs], {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    // Keep stdin ignored on children so wrangler/vite do not hijack raw TTY mode or swallow Ctrl+C.
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: !IS_WIN,
    windowsHide: false,
  });
}

function canConnect(port, host) {
  return new Promise((resolve) => {
    const sock = net.createConnection({ port, host });
    const finish = (connected) => {
      sock.removeAllListeners();
      sock.destroy();
      resolve(connected);
    };
    sock.setTimeout(250);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
  });
}

async function isPortAvailable(port, host) {
  // On Windows, a server.listen() check alone can report available even when another
  // process is already accepting connections on localhost/::1; probe actively first.
  if (await canConnect(port, host)) {
    return false;
  }
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', (err) => {
      // On hosts without IPv6 loopback enabled, treat ::1 as unavailable protocol rather than a busy port.
      if (host === '::1' && (err?.code === 'EADDRNOTAVAIL' || err?.code === 'EAFNOSUPPORT')) {
        resolve(true);
        return;
      }
      resolve(false);
    });
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen({ port, host, exclusive: true });
  });
}

async function findAvailablePort(startPort, hosts) {
  for (let offset = 0; offset < 25; offset++) {
    const candidate = startPort + offset;
    let free = true;
    for (const host of hosts) {
      if (!(await isPortAvailable(candidate, host))) {
        free = false;
        break;
      }
    }
    if (free) return candidate;
  }
  throw new Error(`Could not find an available local port starting at ${startPort}.`);
}

async function waitForWorkerReady(workerChild, healthUrl, apiPort) {
  const deadline = Date.now() + READINESS_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (workerChild.exitCode !== null || workerChild.signalCode !== null) {
      throw new Error(
        `Cloudflare Worker exited before becoming ready (code=${workerChild.exitCode}, signal=${workerChild.signalCode}). Check if port ${apiPort} is already in use.`,
      );
    }
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
      if (res.ok) {
        const body = await res.json().catch(() => null);
        if (body && body.status === 'ok' && body.service === 'art-of-matcha-api') {
          return body;
        }
      }
    } catch {
      // Worker still starting up
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out after ${READINESS_TIMEOUT_MS / 1000}s waiting for Worker at ${healthUrl}.`);
}

async function waitForViteReady(viteChild, webUrl) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (viteChild.exitCode !== null || viteChild.signalCode !== null) {
      throw new Error(
        `Vite dev server exited before becoming ready (code=${viteChild.exitCode}, signal=${viteChild.signalCode}).`,
      );
    }
    try {
      const res = await fetch(webUrl, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch {
      // Vite still booting
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`Timed out waiting for Vite dev server at ${webUrl}.`);
}

async function main() {
  const wranglerBin = resolveBin('wrangler', path.join('bin', 'wrangler.js'));
  const viteBin = resolveBin('vite', path.join('bin', 'vite.js'));

  // Wrangler requires the static assets directory (./dist) to exist on startup, even in a fresh clone.
  fs.mkdirSync(path.join(ROOT, 'dist'), { recursive: true });

  const children = [];
  let shuttingDown = false;

  const shutdown = (exitCode = 0, reason = '') => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reason) logDev(reason);

    for (const child of children) {
      terminateChildTree(child);
    }

    if (IS_WIN) {
      process.exit(exitCode);
      return;
    }

    // Give POSIX children a brief grace window to exit cleanly, then force kill any stragglers.
    const forceTimer = setTimeout(() => {
      for (const child of children) {
        forceKillPosixGroup(child);
      }
      process.exit(exitCode);
    }, 2500);
    forceTimer.unref();

    Promise.all(
      children.map(
        (child) =>
          new Promise((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            child.once('exit', () => resolve());
          }),
      ),
    ).then(() => {
      clearTimeout(forceTimer);
      process.exit(exitCode);
    });
  };

  process.on('SIGINT', () => shutdown(0, 'Stopping frontend and backend...'));
  process.on('SIGTERM', () => shutdown(0, 'Received SIGTERM; stopping frontend and backend...'));
  if (!IS_WIN) {
    process.on('SIGHUP', () => shutdown(0, 'Received SIGHUP; stopping frontend and backend...'));
  }
  // Support Ctrl+C byte (0x03) over non-TTY / mintty / piped stdin (e.g. Git Bash on Windows).
  if (!process.stdin.isTTY) {
    process.stdin.on('data', (chunk) => {
      if (chunk.includes(0x03)) {
        shutdown(0, 'Stopping frontend and backend...');
      }
    });
    process.stdin.unref?.();
  }

  // Ensure we bind to free local ports so an unrelated local server never collides or hijacks /api.
  const apiPort = await findAvailablePort(REQUESTED_API_PORT, [API_HOST]);
  const webPort = await findAvailablePort(REQUESTED_WEB_PORT, ['127.0.0.1', '::1']);
  const healthUrl = `http://${API_HOST}:${apiPort}/api/health`;

  if (apiPort !== REQUESTED_API_PORT) {
    logDev(`Port ${REQUESTED_API_PORT} is busy; using API port ${apiPort}.`);
  }
  if (webPort !== REQUESTED_WEB_PORT) {
    logDev(`Port ${REQUESTED_WEB_PORT} is busy; using frontend port ${webPort}.`);
  }

  const modeLabel = SANDBOX_MODE
    ? 'Private Local Sandbox (uses .dev.vars)'
    : 'Portfolio Demo Mode (zero credentials required)';

  logDev(`Starting Art of Matcha — ${color.bold(modeLabel)}`);
  logDev(`Booting Cloudflare Worker API on http://${API_HOST}:${apiPort} ...`);

  const wranglerArgs = [
    'dev',
    '--ip',
    API_HOST,
    '--port',
    String(apiPort),
    '--show-interactive-dev-session=false',
  ];
  if (!SANDBOX_MODE) {
    wranglerArgs.push(
      '--env',
      'demo',
      '--var',
      `ALLOWED_ORIGINS:http://localhost:${webPort},http://127.0.0.1:${webPort}`,
    );
  }

  const workerChild = spawnNodeScript(wranglerBin, wranglerArgs);
  children.push(workerChild);
  pipePrefixed(workerChild.stdout, color.api('[api]'), process.stdout);
  pipePrefixed(workerChild.stderr, color.api('[api]'), process.stderr);

  workerChild.on('exit', (code, signal) => {
    if (shuttingDown) return;
    logErr(`Cloudflare Worker stopped unexpectedly (code=${code}, signal=${signal}).`);
    shutdown(code || 1);
  });

  let health;
  try {
    health = await waitForWorkerReady(workerChild, healthUrl, apiPort);
  } catch (err) {
    if (!shuttingDown) {
      logErr(err instanceof Error ? err.message : String(err));
      shutdown(1);
    }
    return;
  }

  if (shuttingDown) return;

  logDev(
    `Worker API ready (${health.publicDemoMode ? 'publicDemoMode: true' : `env: ${health.environment ?? 'development'}`}). Starting Vite frontend...`,
  );

  const viteArgs = ['--port', String(webPort), '--strictPort'];
  const viteChild = spawnNodeScript(viteBin, viteArgs, {
    AOM_API_TARGET: `http://${API_HOST}:${apiPort}`,
  });
  children.push(viteChild);
  pipePrefixed(viteChild.stdout, color.web('[web]'), process.stdout);
  pipePrefixed(viteChild.stderr, color.web('[web]'), process.stderr);

  viteChild.on('exit', (code, signal) => {
    if (shuttingDown) return;
    logErr(`Vite dev server stopped unexpectedly (code=${code}, signal=${signal}).`);
    shutdown(code || 1);
  });

  const webUrl = `http://localhost:${webPort}`;
  try {
    await waitForViteReady(viteChild, webUrl);
  } catch (err) {
    if (!shuttingDown) {
      logErr(err instanceof Error ? err.message : String(err));
      shutdown(1);
    }
    return;
  }

  if (shuttingDown) return;

  logDev(`Storefront:       ${color.bold(webUrl)}`);
  logDev(`Staff Demo:       ${color.bold(`${webUrl}/staff`)}`);
  logDev(`API Health:       ${color.dim(healthUrl)}`);
  logDev(color.dim('Press Ctrl+C to stop both services.'));
}

main().catch((err) => {
  logErr(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
