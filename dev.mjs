#!/usr/bin/env node
/**
 * FlowPilot dev orchestrator.
 *
 * Starts all three services at once, prefixes each one's output with its name,
 * and tears everything down on Ctrl+C (or as soon as any single service exits).
 *
 * Before starting, any process still listening on one of the target ports is
 * stopped, so a re-run never fails with EADDRINUSE.
 *
 *   node dev.mjs
 *
 * Services and ports:
 *   ai-backend  :3000   node --watch server.js
 *   backend     :4000   npm run dev        (node --watch src/server.js)
 *   frontend    :3100   npm run dev        (next dev; 3000 is taken by ai-backend)
 *
 * No dependencies — just Node 20+.
 */

import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const isWindows = process.platform === 'win32';
const RESET = '\x1b[0m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const GREEN = '\x1b[32m';

const services = [
  {
    name: 'ai-backend',
    color: '\x1b[35m', // magenta
    cwd: 'ai-backend',
    port: 3000,
    command: 'node --watch server.js',
  },
  {
    name: 'backend',
    color: '\x1b[36m', // cyan
    cwd: 'backend',
    port: 4000,
    command: 'npm run dev',
  },
  {
    name: 'frontend',
    color: '\x1b[32m', // green
    cwd: 'frontend',
    port: 3100,
    command: 'npm run dev',
    // `next dev` reads PORT (verified in the bundled Next 16 CLI docs).
    env: { PORT: '3100' },
  },
];

const children = [];
let shuttingDown = false;

function log(name, color, message) {
  for (const line of String(message).split(/\r?\n/)) {
    if (!line.trim()) continue;
    process.stdout.write(`${color}[${name}]${RESET} ${line}\n`);
  }
}

function start(service) {
  const child = spawn(service.command, {
    cwd: path.join(ROOT, service.cwd),
    env: { ...process.env, FORCE_COLOR: '1', ...(service.env || {}) },
    shell: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  child.stdout.on('data', (data) => log(service.name, service.color, data));
  child.stderr.on('data', (data) => log(service.name, service.color, data));

  child.on('error', (error) => {
    log(service.name, RED, `failed to start: ${error.message}`);
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    const how = signal ? `signal ${signal}` : `code ${code ?? '-'}`;
    log(service.name, RED, `exited (${how})`);
    shutdown(typeof code === 'number' ? code : 1);
  });

  children.push({ child, service });
  log(service.name, service.color, `starting: ${service.command}`);
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write('\nStopping all services...\n');

  for (const { child } of children) {
    if (!child.pid || child.killed) continue;
    if (isWindows) {
      // /T kills the whole tree (cmd -> npm -> node), /F forces it.
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  }

  setTimeout(() => process.exit(code), 1000).unref();
}

function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    const finish = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(400, () => finish(false));
  });
}

function exec(command, args = []) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => (stdout += chunk));
    child.stderr?.on('data', (chunk) => (stderr += chunk));
    child.on('error', (error) => resolve({ code: -1, stdout, stderr, error }));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// "0.0.0.0:3000" -> 3000, "[::]:3000" -> 3000
function portFromAddress(address) {
  const text = String(address);
  const index = text.lastIndexOf(':');
  if (index === -1) return NaN;
  return Number(text.slice(index + 1));
}

function normalizePids(pids) {
  const seen = new Set();
  const clean = [];
  for (const raw of pids) {
    const pid = Number(raw);
    // 0 is "any process" and on Windows 4 is the system kernel; never touch those.
    if (!Number.isInteger(pid) || pid <= (isWindows ? 4 : 1)) continue;
    if (pid === process.pid || seen.has(pid)) continue;
    seen.add(pid);
    clean.push(pid);
  }
  return clean;
}

async function windowsListeningPids(port) {
  const query =
    `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue` +
    ' | ForEach-Object { $_.OwningProcess }';
  const ps = await exec('powershell', ['-NoProfile', '-NonInteractive', '-Command', query]);
  if (ps.code === 0) {
    const pids = normalizePids(ps.stdout.split(/\r?\n/).filter(Boolean));
    if (pids.length || !(await portInUse(port))) return pids;
  }

  // Fallback for machines without the NetTCpConnection cmdlet, or when PowerShell
  // reports nothing while something is clearly still bound to the port.
  const netstat = await exec('netstat', ['-ano', '-p', 'tcp']);
  if (netstat.code !== 0) return [];
  const pids = [];
  for (const line of netstat.stdout.split(/\r?\n/)) {
    const match = line.match(/^\s*TCP\s+(\S+)\s+\S+\s+(\S+)\s+(\d+)\s*$/i);
    if (!match) continue;
    if (portFromAddress(match[1]) !== port) continue;
    if (match[3].toUpperCase() !== 'LISTENING') continue;
    pids.push(match[4]);
  }
  return normalizePids(pids);
}

async function posixListeningPids(port) {
  const lsof = await exec('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  if (lsof.code !== 0) return [];
  return normalizePids(lsof.stdout.split(/\r?\n/).filter(Boolean));
}

async function listeningPids(port) {
  return isWindows ? windowsListeningPids(port) : posixListeningPids(port);
}

async function killPid(pid, force = false) {
  if (isWindows) {
    await exec('taskkill', ['/pid', String(pid), '/T', '/F']);
  } else {
    await exec('kill', [force ? '-KILL' : '-TERM', String(pid)]);
  }
}

/**
 * Stop whatever is listening on a target port, then wait until it is free.
 * Windows kills immediately (/F); POSIX sends SIGTERM and escalates to SIGKILL.
 */
async function freePort(service) {
  const initial = await listeningPids(service.port);

  if (initial.length) {
    for (const pid of initial) {
      log(service.name, YELLOW, `port ${service.port} held by pid ${pid} — stopping it`);
      await killPid(pid);
    }
  } else if (await portInUse(service.port)) {
    // We cannot kill what we cannot identify — surface it instead of hanging.
    log(service.name, YELLOW, `port ${service.port} is busy but no owning process was found`);
    return { freed: false };
  } else {
    return { freed: true };
  }

  const startedAt = Date.now();
  let forced = false;

  while (Date.now() - startedAt < 8000) {
    await sleep(250);
    const remaining = await listeningPids(service.port);

    if (!isWindows && !forced && remaining.length && Date.now() - startedAt > 3000) {
      forced = true;
      for (const pid of remaining) await killPid(pid, true);
      continue;
    }
    if (!remaining.length && !(await portInUse(service.port))) {
      log(service.name, GREEN, `port ${service.port} is free`);
      return { freed: true };
    }
  }

  log(service.name, YELLOW, `port ${service.port} could not be freed`);
  return { freed: false };
}

async function releasePorts() {
  const results = await Promise.all(services.map((service) => freePort(service)));
  const stuck = services.filter((_, index) => !results[index].freed);
  if (stuck.length) {
    process.stdout.write(
      `${YELLOW}Warning:${RESET} these ports are still in use, so the services may fail to bind:\n` +
        stuck.map((service) => `  - ${service.name} (port ${service.port})`).join('\n') +
        '\n\n'
    );
  }
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

await releasePorts();

for (const service of services) {
  start(service);
}

process.stdout.write(
  '\n' +
    'ai-backend  -> http://localhost:3000\n' +
    'backend     -> http://localhost:4000\n' +
    'frontend    -> http://localhost:3100\n' +
    'Press Ctrl+C to stop everything.\n\n'
);
