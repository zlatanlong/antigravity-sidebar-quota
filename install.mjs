import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PLUGIN_ID = 'sidebar-quota-card';
const HUB_URL_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_SRC = path.join(__dirname, 'plugin');

function parseArgs(argv) {
  let command = '';
  let json = false;
  let homeDir = '';
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--help' || a === '-h') help = true;
    else if (a === '--home') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) throw new Error('--home requires a directory path');
      homeDir = next;
      i++;
    } else if (!a.startsWith('-') && !command) {
      command = a;
    } else {
      throw new Error(`Unknown argument: ${a}`);
    }
  }
  return { command: command || 'status', json, homeDir, help };
}

function assertNodeVersion() {
  const [major] = process.versions.node.split('.').map(Number);
  if (!Number.isFinite(major) || major < 22) {
    throw new Error(`Node.js >= 22.0.0 is required (current: ${process.versions.node})`);
  }
}

function resolvePaths(homeDir) {
  const baseHome = homeDir ? path.resolve(homeDir) : os.homedir();
  return {
    baseHome,
    pluginDest: path.join(baseHome, '.gemini', 'config', 'plugins', PLUGIN_ID),
    sidecarDataDir: path.join(baseHome, '.gemini', 'antigravity', 'sidecar_data', PLUGIN_ID)
  };
}

function resolvePortFile(baseHome) {
  const override = process.env.ANTIGRAVITY_CDP_PORT_FILE || process.env.AGY_BROWSER_ACTIVE_PORT_FILE;
  if (override && fs.existsSync(override)) return override;
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(baseHome, 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(baseHome, 'Library', 'Application Support', 'Antigravity - Insiders', 'DevToolsActivePort'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(baseHome, 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(appData, 'Antigravity - Insiders', 'DevToolsActivePort'));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(baseHome, '.config');
    candidates.push(path.join(xdg, 'Antigravity', 'DevToolsActivePort'));
    candidates.push(path.join(xdg, 'Antigravity - Insiders', 'DevToolsActivePort'));
  }
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function readCdpPort(baseHome) {
  const portFile = resolvePortFile(baseHome);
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
  if (!port) return Promise.resolve([]);
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/json/list', timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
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

function evalInTarget(wsUrl, expression, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let ws;
    const done = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(tid);
      try {
        if (ws && ws.readyState < 2) ws.close();
      } catch {}
      if (err) reject(err);
      else resolve(val);
    };
    const tid = setTimeout(() => done(new Error('CDP eval timeout')), timeoutMs);
    try {
      ws = new WebSocket(wsUrl);
    } catch (err) {
      done(err);
      return;
    }
    ws.addEventListener('open', () => {
      if (settled) return;
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true, awaitPromise: false }
        })
      );
    });
    ws.addEventListener('message', (ev) => {
      if (settled) return;
      try {
        const msg = JSON.parse(String(ev.data || '{}'));
        if (msg.id !== 1) return;
        if (msg.error) return done(new Error(msg.error.message || 'CDP error'));
        done(null, msg.result?.result?.value);
      } catch (err) {
        done(err);
      }
    });
    ws.addEventListener('error', () => done(new Error('CDP error')));
    ws.addEventListener('close', () => {
      if (!settled) done(new Error('CDP closed'));
    });
  });
}

function syncDir(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true });
  const srcNames = new Set(srcEntries.map((e) => e.name));

  for (const existing of fs.readdirSync(destDir, { withFileTypes: true })) {
    if (!srcNames.has(existing.name)) {
      fs.rmSync(path.join(destDir, existing.name), { recursive: true, force: true });
    }
  }

  for (const entry of srcEntries) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      syncDir(s, d);
    } else if (entry.isFile()) {
      const content = fs.readFileSync(s);
      fs.writeFileSync(d, content);
    }
  }
}

function readPluginVersion(dir) {
  try {
    const p = path.join(dir, 'plugin.json');
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    return parsed?.name === PLUGIN_ID ? parsed.version || null : null;
  } catch {
    return null;
  }
}

function readInjectHash(dir) {
  try {
    const p = path.join(dir, 'sidecars', 'quota_injector', 'inject.js');
    if (!fs.existsSync(p)) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(p, 'utf8'), 'utf8').digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

async function runStatus(paths) {
  const installedVersion = readPluginVersion(paths.pluginDest);
  const expectedHash = readInjectHash(paths.pluginDest);
  const cdpPort = readCdpPort(paths.baseHome);
  const targets = await fetchHubTargets(cdpPort);
  let live = null;

  if (targets.length) {
    try {
      live = await evalInTarget(
        targets[0].webSocketDebuggerUrl,
        `(() => {
          const root = document.getElementById('sqc-sidebar-quota-root');
          return {
            mounted: Boolean(root && root.isConnected),
            healthy: Boolean(globalThis.__sqcQuotaWidget?.healthy),
            hash: globalThis.__sqcQuotaWidget?.hash || null,
            viewMode: globalThis.__sqcQuotaWidget?.snapshot?.viewMode || null,
            text: root ? root.innerText.replace(/\\s+/g, ' ').trim() : ''
          };
        })()`
      );
    } catch {}
  }

  return {
    ok: true,
    action: 'status',
    pluginId: PLUGIN_ID,
    installed: Boolean(installedVersion),
    version: installedVersion,
    expectedHash,
    pluginDir: paths.pluginDest,
    cdpPort: cdpPort || null,
    cdpReady: Boolean(cdpPort && targets.length),
    live
  };
}

async function runInstall(paths) {
  if (!fs.existsSync(path.join(PLUGIN_SRC, 'plugin.json'))) {
    throw new Error(`Missing plugin source directory: ${PLUGIN_SRC}`);
  }
  syncDir(PLUGIN_SRC, paths.pluginDest);
  const version = readPluginVersion(paths.pluginDest);
  const expectedHash = readInjectHash(paths.pluginDest);
  const cdpPort = readCdpPort(paths.baseHome);
  const targets = await fetchHubTargets(cdpPort);

  return {
    ok: true,
    action: 'install',
    pluginId: PLUGIN_ID,
    version,
    expectedHash,
    pluginDir: paths.pluginDest,
    cdpPort: cdpPort || null,
    cdpReady: Boolean(cdpPort && targets.length),
    note: 'If Antigravity is running, it will discover and run the sidecar automatically (or enable it on the Customizations page).'
  };
}

async function runUninstall(paths) {
  const cdpPort = readCdpPort(paths.baseHome);
  const targets = await fetchHubTargets(cdpPort);
  for (const t of targets) {
    try {
      await evalInTarget(t.webSocketDebuggerUrl, 'try { globalThis.__sqcQuotaWidget?.dispose(); } catch {}', 1500);
    } catch {}
  }

  let removed = false;
  if (fs.existsSync(paths.pluginDest)) {
    const manifestPath = path.join(paths.pluginDest, 'plugin.json');
    if (fs.existsSync(manifestPath)) {
      const meta = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (meta?.name !== PLUGIN_ID) {
        throw new Error(`Refusing to remove ${paths.pluginDest}: plugin.json name mismatch`);
      }
    }
    fs.rmSync(paths.pluginDest, { recursive: true, force: true });
    removed = true;
  }

  return {
    ok: true,
    action: 'uninstall',
    pluginId: PLUGIN_ID,
    removed,
    pluginDir: paths.pluginDest
  };
}

const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

if (isMain) {
  const usage = 'Usage: node install.mjs <install|status|uninstall> [--json] [--home <path>]';
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(usage);
      process.exit(0);
    }
    assertNodeVersion();
    const paths = resolvePaths(args.homeDir);
    let result;
    if (args.command === 'install') result = await runInstall(paths);
    else if (args.command === 'status') result = await runStatus(paths);
    else if (args.command === 'uninstall') result = await runUninstall(paths);
    else throw new Error(`Unknown command: ${args.command}\n${usage}`);

    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `[${result.pluginId}] ${result.action} ok | installed=${result.installed ?? true} | version=${result.version || '-'} | cdpReady=${result.cdpReady ?? '-'}`
      );
      if (result.live) {
        console.log(`Live widget: mounted=${result.live.mounted}, healthy=${result.live.healthy}, text="${result.live.text}"`);
      }
    }
  } catch (err) {
    console.error(err?.message || String(err));
    process.exit(1);
  }
}
