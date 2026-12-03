import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INJECT_PATH = path.join(__dirname, 'inject.js');
const POLL_INTERVAL_MS = 4000;
const CDP_TIMEOUT_MS = 5000;
const SHUTDOWN_TIMEOUT_MS = 1500;
const HUB_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;

let stopping = false;
let inFlight = false;
let timer = null;

function resolvePortFile() {
  const override = process.env.ANTIGRAVITY_CDP_PORT_FILE || process.env.AGY_BROWSER_ACTIVE_PORT_FILE;
  if (override && fs.existsSync(override)) return override;
  const home = os.homedir();
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(home, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(home, 'Library', 'Application Support', 'Antigravity - Insiders', 'DevToolsActivePort'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(appData, 'Antigravity - Insiders', 'DevToolsActivePort'));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    candidates.push(path.join(xdg, 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(xdg, 'Antigravity - Insiders', 'DevToolsActivePort'));
  }
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function readCdpPort() {
  const portFile = resolvePortFile();
  if (!portFile) return 0;
  try {
    const raw = fs.readFileSync(portFile, 'utf8').trim();
    const port = Number(raw.split(/\r?\n/)[0]);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
  } catch {
    return 0;
  }
}

function fetchHubTargets(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          const list = JSON.parse(body);
          if (!Array.isArray(list)) return resolve([]);
          resolve(
            list.filter(
              (t) =>
                t &&
                t.type === 'page' &&
                typeof t.webSocketDebuggerUrl === 'string' &&
                HUB_URL_RE.test(String(t.url || ''))
            )
          );
        } catch {
          resolve([]);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
    req.on('error', () => resolve([]));
  });
}

function evalInTarget(wsUrl, expression, timeoutMs = CDP_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      try {
        if (ws && ws.readyState < 2) ws.close();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };

    const timerId = setTimeout(() => done(new Error('CDP eval timeout')), timeoutMs);

    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      done(err);
      return;
    }

    ws.addEventListener('open', () => {
      if (settled) return;
      try {
        ws.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: false }
          })
        );
      } catch (err) {
        done(err);
      }
    });

    ws.addEventListener('message', (event) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(event.data || '{}'));
        if (msg.id !== 1) return;
        if (msg.error) return done(new Error(msg.error.message || 'CDP error'));
        if (msg.result?.exceptionDetails) {
          const desc =
            msg.result.exceptionDetails.exception?.description ||
            msg.result.exceptionDetails.text ||
            'Runtime exception';
          return done(new Error(desc));
        }
        done(null, msg.result?.result?.value);
      } catch (err) {
        done(err);
      }
    });

    ws.addEventListener('error', () => done(new Error('CDP socket error')));
    ws.addEventListener('close', () => {
      if (!settled) done(new Error('CDP socket closed early'));
    });
  });
}

function readBundle() {
  const source = fs.readFileSync(INJECT_PATH, 'utf8');
  const hash = crypto.createHash('sha256').update(source, 'utf8').digest('hex').slice(0, 16);
  return { source, hash };
}

async function tick() {
  if (stopping || inFlight) return;
  inFlight = true;
  try {
    const port = readCdpPort();
    if (!port) return;
    const targets = await fetchHubTargets(port);
    if (!targets.length) return;
    const { source, hash } = readBundle();
    const checkExpr = `Boolean(globalThis.__sqcQuotaWidget && globalThis.__sqcQuotaWidget.hash === ${JSON.stringify(
      hash
    )} && globalThis.__sqcQuotaWidget.healthy === true)`;
    const injectExpr = `((__SQC_HASH__) => {\n${source}\n})(${JSON.stringify(hash)});`;

    await Promise.all(
      targets.map(async (target) => {
        try {
          const ok = await evalInTarget(target.webSocketDebuggerUrl, checkExpr);
          if (!ok && !stopping) {
            await evalInTarget(target.webSocketDebuggerUrl, injectExpr);
          }
        } catch {}
      })
    );
  } catch {
  } finally {
    inFlight = false;
  }
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  if (timer) clearInterval(timer);
  try {
    const port = readCdpPort();
    if (port) {
      const targets = await fetchHubTargets(port);
      if (targets.length) {
        await Promise.race([
          Promise.allSettled(
            targets.map((t) =>
              evalInTarget(t.webSocketDebuggerUrl, 'try { globalThis.__sqcQuotaWidget?.dispose(); } catch {}', 1200)
            )
          ),
          new Promise((r) => setTimeout(r, SHUTDOWN_TIMEOUT_MS))
        ]);
      }
    }
  } catch {}
  process.exit(0);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

timer = setInterval(tick, POLL_INTERVAL_MS);
void tick();
