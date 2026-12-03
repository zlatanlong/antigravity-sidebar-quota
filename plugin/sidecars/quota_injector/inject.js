((bundleHash) => {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.top !== window) return;
  if (String(window.location?.protocol || '').startsWith('plugin:')) return;

  try {
    globalThis.__sqcQuotaWidget?.dispose?.();
  } catch {}

  const STYLE_ID = 'sqc-quota-style';
  const ROOT_ID = 'sqc-sidebar-quota-root';
  const POPOVER_ID = 'sqc-quota-popover';
  const MODE_KEY = 'sqc_view_mode_v1';
  const MOUNT_INTERVAL_MS = 2500;
  const TIME_INTERVAL_MS = 30000;
  const FALLBACK_POLL_MS = 60000;
  const MAX_FIBER_NODES = 6000;

  let disposed = false;
  let cachedService = null;
  let lastData = null;
  let lastUpdatedAt = 0;
  let lastDirectFetchAt = 0;
  let lastPowertoolsAccRef = null;
  let refreshing = false;
  let lastRenderSig = '';
  let lastPopoverSig = '';
  let hoverOpenTimer = null;
  let hoverCloseTimer = null;
  let popoverVisible = false;
  let resizeObserver = null;
  let observedParent = null;
  let compactMode = false;

  const isZh = () => {
    const lang = String(
      globalThis.__agyPowertools?.settings?.language || document.documentElement?.lang || navigator.language || ''
    ).toLowerCase();
    return !lang || lang.startsWith('zh');
  };

  const getViewMode = () => {
    try {
      return localStorage.getItem(MODE_KEY) === 'ring' ? 'ring' : 'bar';
    } catch {
      return 'bar';
    }
  };

  const setViewMode = (mode) => {
    try {
      localStorage.setItem(MODE_KEY, mode);
    } catch {}
  };

  const escapeHtml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const toneForPct = (pct) => {
    if (pct == null || Number.isNaN(pct)) return 'unknown';
    if (pct > 50) return 'ok';
    if (pct >= 20) return 'warn';
    return 'low';
  };

  const toneColor = (tone) => {
    if (tone === 'ok') return 'var(--success, #4E9E60)';
    if (tone === 'warn') return 'var(--warning, #C98A2C)';
    if (tone === 'low') return 'var(--error, #D64843)';
    return 'var(--muted-foreground, #888)';
  };

  const parseTimestampMs = (raw) => {
    if (!raw) return null;
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
    if (typeof raw === 'string') {
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? parsed : null;
    }
    if (typeof raw === 'object' && raw.seconds != null) {
      const sec = Number(raw.seconds);
      if (!Number.isFinite(sec) || sec <= 0) return null;
      const nanos = Number(raw.nanos || 0);
      return sec * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
    }
    return null;
  };

  const formatCountdown = (ms, zh) => {
    if (!ms || ms <= Date.now()) return zh ? '即将重置' : 'Resetting soon';
    const diffSec = Math.max(0, Math.floor((ms - Date.now()) / 1000));
    const days = Math.floor(diffSec / 86400);
    const hours = Math.floor((diffSec % 86400) / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    if (zh) {
      if (days > 0) return `${days}天${hours}小时后重置`;
      if (hours > 0) return `${hours}小时${mins}分后重置`;
      return `${Math.max(1, mins)}分钟后重置`;
    }
    if (days > 0) return `Resets in ${days}d ${hours}h`;
    if (hours > 0) return `Resets in ${hours}h ${mins}m`;
    return `Resets in ${Math.max(1, mins)}m`;
  };

  const formatExactTime = (ms) => {
    if (!ms) return '';
    try {
      const d = new Date(ms);
      const now = new Date();
      const sameDay =
        d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      const pad = (n) => String(n).padStart(2, '0');
      const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      return sameDay ? hhmm : `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hhmm}`;
    } catch {
      return '';
    }
  };

  const formatUpdatedAgo = (ts, zh) => {
    if (!ts) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (sec < 15) return zh ? '刚刚更新' : 'Just now';
    if (sec < 60) return zh ? `${sec}秒前更新` : `${sec}s ago`;
    const min = Math.floor(sec / 60);
    return zh ? `${min}分钟前更新` : `${min}m ago`;
  };

  function parseAccountQuota(acc) {
    if (!acc || typeof acc !== 'object') return [];
    const groups = Array.isArray(acc.groups) ? acc.groups : [];
    const out = [];
    for (const g of groups) {
      const buckets = Array.isArray(g.buckets) ? g.buckets : [];
      if (!buckets.length) continue;
      const name = String(g.displayName || '');
      const ids = buckets.map((b) => String(b.bucketId || '')).join(',');
      let shortName = name;
      let order = 10;
      if (/gemini/i.test(name) || /gemini-/i.test(ids)) {
        shortName = 'Gemini';
        order = 1;
      } else if (/claude|gpt|3p/i.test(name) || /3p-/i.test(ids)) {
        shortName = 'Claude/GPT';
        order = 2;
      }

      const parseBucket = (win) => {
        const b = buckets.find((x) => x.window === win || String(x.bucketId || '').endsWith('-' + win));
        if (!b) return null;
        let frac = null;
        if (b.remaining?.case === 'remainingFraction' && b.remaining.value != null) {
          frac = Number(b.remaining.value);
        } else if (typeof b.remainingFraction === 'number') {
          frac = b.remainingFraction;
        }
        const resetTimeMs = parseTimestampMs(b.resetTime);
        const isReset = Boolean(resetTimeMs && resetTimeMs <= Date.now());
        if (isReset) frac = 1;
        if (frac != null && Number.isFinite(frac)) {
          frac = Math.min(1, Math.max(0, frac));
        } else {
          frac = null;
        }
        const pct = frac != null ? Math.round(frac * 100) : null;
        return {
          window: win,
          pct,
          frac,
          tone: toneForPct(pct),
          resetTimeMs,
          isReset
        };
      };

      const b5h = parseBucket('5h');
      const bWeekly = parseBucket('weekly');
      if (!b5h && !bWeekly) continue;

      const rawDesc = String(g.description || '').replace(/^Models within this group:\s*/i, '').trim();
      out.push({
        order,
        shortName,
        displayName: name || shortName,
        modelsText: rawDesc,
        b5h,
        bWeekly
      });
    }
    out.sort((a, b) => a.order - b.order);
    return out;
  }

  function findCloudCodeService() {
    if (cachedService && typeof cachedService.retrieveUserQuotaSummary === 'function') {
      return cachedService;
    }
    const rootEl =
      document.getElementById('root') ||
      document.getElementById('react-app') ||
      document.body?.firstElementChild ||
      null;
    if (!rootEl) return null;
    let rootFiber = null;
    try {
      for (const k of Object.keys(rootEl)) {
        if (k.startsWith('__reactContainer$') || k.startsWith('__reactFiber$')) {
          const cand = rootEl[k];
          if (cand && typeof cand === 'object') {
            rootFiber = cand.current || cand;
            break;
          }
        }
      }
    } catch {
      return null;
    }
    if (!rootFiber) return null;

    const visited = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    const queue = [rootFiber];
    let head = 0;
    let steps = 0;

    const inspectVal = (val) => {
      if (!val || typeof val !== 'object') return null;
      if (typeof val.retrieveUserQuotaSummary === 'function') return val;
      if (val.cloudCodeService && typeof val.cloudCodeService.retrieveUserQuotaSummary === 'function') {
        return val.cloudCodeService;
      }
      return null;
    };

    while (head < queue.length && steps < MAX_FIBER_NODES) {
      const node = queue[head++];
      steps++;
      if (!node || typeof node !== 'object') continue;
      if (visited) {
        if (visited.has(node)) continue;
        visited.add(node);
      }

      const candProps = [node.memoizedProps, node.pendingProps, node.stateNode];
      for (const p of candProps) {
        const hit = inspectVal(p);
        if (hit) {
          cachedService = hit;
          return hit;
        }
        if (p && typeof p === 'object' && p.value) {
          const hv = inspectVal(p.value);
          if (hv) {
            cachedService = hv;
            return hv;
          }
        }
      }

      let hook = node.memoizedState;
      let hGuard = 0;
      while (hook && typeof hook === 'object' && hGuard++ < 32) {
        const hv = inspectVal(hook.memoizedState) || inspectVal(hook.memoizedState?.current);
        if (hv) {
          cachedService = hv;
          return hv;
        }
        hook = hook.next;
      }

      if (node.child) queue.push(node.child);
      if (node.sibling) queue.push(node.sibling);
    }
    return null;
  }

  async function fetchQuota(force = false) {
    if (force) {
      if (refreshing) return lastData;
      const svc = findCloudCodeService();
      if (!svc) return lastData;
      refreshing = true;
      renderCard();
      try {
        const reply = await svc.retrieveUserQuotaSummary({ forceRefresh: true });
        const raw = reply?.response || reply;
        const parsed = parseAccountQuota(raw);
        if (parsed.length) {
          lastData = parsed;
          const now = Date.now();
          lastUpdatedAt = now;
          lastDirectFetchAt = now;
          lastPowertoolsAccRef = globalThis.__agyPowertools?.account || null;
        }
      } catch {
      } finally {
        refreshing = false;
        renderCard();
        if (popoverVisible) renderPopover();
      }
      return lastData;
    }

    const ptAcc = globalThis.__agyPowertools?.account || null;
    if (ptAcc && ptAcc !== lastPowertoolsAccRef) {
      const parsed = parseAccountQuota(ptAcc);
      if (parsed.length) {
        lastPowertoolsAccRef = ptAcc;
        lastData = parsed;
        lastUpdatedAt = Date.now();
        renderCard();
        if (popoverVisible) renderPopover();
        return lastData;
      }
    }

    if (refreshing) return lastData;
    const now = Date.now();
    const lastFreshAt = Math.max(lastUpdatedAt, lastDirectFetchAt);
    if (lastData && now - lastFreshAt < FALLBACK_POLL_MS) {
      return lastData;
    }

    const svc = findCloudCodeService();
    if (!svc) return lastData;
    refreshing = true;
    try {
      const reply = await svc.retrieveUserQuotaSummary({});
      const raw = reply?.response || reply;
      const parsed = parseAccountQuota(raw);
      if (parsed.length) {
        lastData = parsed;
        const doneAt = Date.now();
        lastUpdatedAt = doneAt;
        lastDirectFetchAt = doneAt;
        lastPowertoolsAccRef = globalThis.__agyPowertools?.account || null;
        renderCard();
        if (popoverVisible) renderPopover();
      }
    } catch {
    } finally {
      refreshing = false;
    }
    return lastData;
  }

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${ROOT_ID} {
        margin: 2px 0 6px 0;
        padding: 8px 9px;
        border-radius: 9px;
        border: 1px solid var(--card-border, var(--border, rgba(128,128,128,0.22)));
        background: color-mix(in srgb, var(--card, #ffffff) 74%, var(--sidebar, transparent));
        color: var(--foreground, inherit);
        font-size: 11px;
        line-height: 1.35;
        user-select: none;
        box-sizing: border-box;
        transition: border-color 140ms ease, background-color 140ms ease;
      }
      #${ROOT_ID}:hover {
        border-color: var(--border, rgba(128,128,128,0.36));
        background: var(--card, rgba(255,255,255,0.06));
      }
      #${ROOT_ID} .sqc-hdr {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-bottom: 7px;
      }
      #${ROOT_ID} .sqc-title-wrap {
        display: flex;
        align-items: center;
        gap: 5px;
        min-width: 0;
        color: var(--muted-foreground, #888);
        font-size: 11px;
        font-weight: 500;
      }
      #${ROOT_ID} .sqc-title {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #${ROOT_ID} .sqc-actions {
        display: flex;
        align-items: center;
        gap: 2px;
        flex-shrink: 0;
      }
      #${ROOT_ID} .sqc-icon-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 20px;
        height: 20px;
        padding: 0;
        border: 0;
        border-radius: 5px;
        background: transparent;
        color: var(--muted-foreground, #888);
        cursor: pointer;
        opacity: 0.72;
        transition: background-color 120ms ease, color 120ms ease, opacity 120ms ease;
      }
      #${ROOT_ID} .sqc-icon-btn:hover {
        background: color-mix(in srgb, var(--foreground, #888) 9%, transparent);
        color: var(--foreground, inherit);
        opacity: 1;
      }
      #${ROOT_ID} .sqc-icon-btn.spinning svg {
        animation: sqc-spin 0.8s linear infinite;
      }
      @keyframes sqc-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      #${ROOT_ID} .sqc-pools {
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      #${ROOT_ID} .sqc-pool-row {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      #${ROOT_ID} .sqc-pool-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        font-variant-numeric: tabular-nums;
      }
      #${ROOT_ID} .sqc-pool-name {
        font-weight: 500;
        color: var(--foreground, inherit);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      #${ROOT_ID} .sqc-pool-nums {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        color: var(--muted-foreground, #888);
        white-space: nowrap;
        flex-shrink: 0;
      }
      #${ROOT_ID} .sqc-pool-nums strong {
        font-weight: 600;
      }
      #${ROOT_ID} .sqc-bars {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 5px;
      }
      #${ROOT_ID} .sqc-track {
        height: 4px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--foreground, #888) 11%, transparent);
        overflow: hidden;
      }
      #${ROOT_ID} .sqc-fill {
        height: 100%;
        border-radius: 999px;
        transition: width 240ms ease, background-color 240ms ease;
      }
      #${ROOT_ID} .sqc-rings-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 6px;
      }
      #${ROOT_ID} .sqc-ring-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 5px 4px;
        border-radius: 7px;
        background: color-mix(in srgb, var(--foreground, #888) 4%, transparent);
      }
      #${ROOT_ID} .sqc-ring-label {
        font-size: 10px;
        font-weight: 500;
        color: var(--muted-foreground, #888);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 100%;
      }
      #${ROOT_ID} .sqc-ring-pair {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 7px;
        font-variant-numeric: tabular-nums;
      }
      #${ROOT_ID} .sqc-ring-unit {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 1px;
      }
      #${ROOT_ID} .sqc-ring-sub {
        font-size: 9.5px;
        color: var(--muted-foreground, #888);
      }
      #${ROOT_ID}[data-compact="1"] {
        padding: 6px 4px;
      }
      #${ROOT_ID}[data-compact="1"] .sqc-hdr {
        justify-content: center;
        margin-bottom: 5px;
      }
      #${ROOT_ID}[data-compact="1"] .sqc-title-wrap {
        display: none;
      }
      #${ROOT_ID}[data-compact="1"] .sqc-rings-grid {
        grid-template-columns: 1fr;
        gap: 5px;
      }
      #${ROOT_ID}[data-compact="1"] .sqc-pools {
        gap: 5px;
      }
      #${ROOT_ID}[data-compact="1"] .sqc-pool-nums {
        display: none;
      }
      #${ROOT_ID} .sqc-empty {
        color: var(--muted-foreground, #888);
        font-size: 10.5px;
        text-align: center;
        padding: 4px 0;
      }
      #${POPOVER_ID} {
        position: fixed;
        z-index: 99999;
        width: 264px;
        padding: 10px 12px;
        border-radius: 10px;
        border: 1px solid var(--card-border, var(--border, rgba(128,128,128,0.28)));
        background: var(--popover, var(--card, #1e2227));
        color: var(--popover-foreground, var(--foreground, #e4e8e9));
        box-shadow: 0 10px 30px rgba(0,0,0,0.22), 0 2px 8px rgba(0,0,0,0.12);
        font-size: 11.5px;
        line-height: 1.4;
        pointer-events: auto;
        opacity: 0;
        transform: translateY(2px);
        transition: opacity 140ms ease, transform 140ms ease;
      }
      #${POPOVER_ID}[data-open="1"] {
        opacity: 1;
        transform: translateY(0);
      }
      #${POPOVER_ID} .sqc-pop-group + .sqc-pop-group {
        margin-top: 10px;
        padding-top: 9px;
        border-top: 1px solid var(--border, rgba(128,128,128,0.18));
      }
      #${POPOVER_ID} .sqc-pop-gname {
        font-weight: 600;
        font-size: 12px;
        margin-bottom: 2px;
      }
      #${POPOVER_ID} .sqc-pop-models {
        font-size: 10.5px;
        color: var(--muted-foreground, #888);
        margin-bottom: 6px;
        line-height: 1.35;
      }
      #${POPOVER_ID} .sqc-pop-bucket + .sqc-pop-bucket {
        margin-top: 6px;
      }
      #${POPOVER_ID} .sqc-pop-bhead {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-variant-numeric: tabular-nums;
        margin-bottom: 3px;
      }
      #${POPOVER_ID} .sqc-pop-btime {
        font-size: 10.5px;
        color: var(--muted-foreground, #888);
        margin-top: 2px;
      }
      #${POPOVER_ID} .sqc-pop-track {
        height: 5px;
        border-radius: 999px;
        background: color-mix(in srgb, var(--foreground, #888) 12%, transparent);
        overflow: hidden;
      }
      #${POPOVER_ID} .sqc-pop-foot {
        margin-top: 9px;
        padding-top: 7px;
        border-top: 1px solid var(--border, rgba(128,128,128,0.16));
        display: flex;
        justify-content: space-between;
        font-size: 10.5px;
        color: var(--muted-foreground, #888);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function renderRingSvg(bucket) {
    const pct = bucket?.pct;
    const frac = bucket?.frac ?? 0;
    const r = 11;
    const c = 2 * Math.PI * r;
    const offset = c * (1 - frac);
    const color = toneColor(bucket?.tone);
    const label = pct != null ? `${pct}` : '—';
    return `
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <circle cx="14" cy="14" r="${r}" fill="none" stroke="color-mix(in srgb, var(--foreground, #888) 14%, transparent)" stroke-width="2.6" />
        <circle cx="14" cy="14" r="${r}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"
          stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"
          transform="rotate(-90 14 14)" />
        <text x="14" y="14.5" text-anchor="middle" dominant-baseline="central" font-size="8.2" font-weight="600" fill="var(--foreground, currentColor)">${label}</text>
      </svg>
    `;
  }

  function renderCard() {
    const root = document.getElementById(ROOT_ID);
    if (!root) return;
    const zh = isZh();
    const mode = compactMode ? 'ring' : getViewMode();
    const groups = lastData || [];
    const sig = JSON.stringify({
      zh,
      mode,
      compactMode,
      refreshing,
      groups: groups.map((g) => ({
        s: g.shortName,
        p5: g.b5h?.pct ?? null,
        t5: g.b5h?.tone ?? 'unknown',
        pw: g.bWeekly?.pct ?? null,
        tw: g.bWeekly?.tone ?? 'unknown'
      }))
    });

    if (sig === lastRenderSig && root.firstElementChild) return;
    lastRenderSig = sig;
    root.setAttribute('data-compact', compactMode ? '1' : '0');

    const titleText = zh ? '模型额度' : 'Model Quota';
    const modeTitle = mode === 'bar' ? (zh ? '切换圆环视图' : 'Switch to Ring view') : (zh ? '切换进度条视图' : 'Switch to Bar view');
    const refreshTitle = zh ? '刷新额度' : 'Refresh quota';

    const modeIcon =
      mode === 'bar'
        ? `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/></svg>`
        : `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 8h16M4 16h10"/></svg>`;

    const headerHtml = `
      <div class="sqc-hdr">
        <div class="sqc-title-wrap">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;color:var(--primary,currentColor)">
            <path d="M12 3a9 9 0 1 0 9 9"/><path d="M12 7v5l3 3"/>
          </svg>
          <span class="sqc-title">${titleText}</span>
        </div>
        <div class="sqc-actions">
          <button type="button" class="sqc-icon-btn" data-sqc-action="toggle-mode" title="${escapeHtml(modeTitle)}" aria-label="${escapeHtml(modeTitle)}">${modeIcon}</button>
          <button type="button" class="sqc-icon-btn${refreshing ? ' spinning' : ''}" data-sqc-action="refresh" title="${escapeHtml(refreshTitle)}" aria-label="${escapeHtml(refreshTitle)}">
            <svg width="11.5" height="11.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
            </svg>
          </button>
        </div>
      </div>
    `;

    let bodyHtml = '';
    if (!groups.length) {
      bodyHtml = `<div class="sqc-empty">${zh ? '正在读取额度…' : 'Loading quota…'}</div>`;
    } else if (mode === 'ring') {
      bodyHtml = `<div class="sqc-rings-grid">${groups
        .map((g) => {
          const s5 = g.b5h ? `<div class="sqc-ring-unit">${renderRingSvg(g.b5h)}<span class="sqc-ring-sub">5h</span></div>` : '';
          const sw = g.bWeekly ? `<div class="sqc-ring-unit">${renderRingSvg(g.bWeekly)}<span class="sqc-ring-sub">${zh ? '周' : 'Wk'}</span></div>` : '';
          return `
            <div class="sqc-ring-card">
              <div class="sqc-ring-label">${escapeHtml(g.shortName)}</div>
              <div class="sqc-ring-pair">${s5}${sw}</div>
            </div>
          `;
        })
        .join('')}</div>`;
    } else {
      bodyHtml = `<div class="sqc-pools">${groups
        .map((g) => {
          const p5 = g.b5h?.pct;
          const pw = g.bWeekly?.pct;
          const c5 = toneColor(g.b5h?.tone);
          const cw = toneColor(g.bWeekly?.tone);
          const w5 = p5 != null ? p5 : 0;
          const ww = pw != null ? pw : 0;
          return `
            <div class="sqc-pool-row">
              <div class="sqc-pool-meta">
                <span class="sqc-pool-name">${escapeHtml(g.shortName)}</span>
                <span class="sqc-pool-nums">
                  <span>5h <strong style="color:${c5}">${p5 != null ? `${p5}%` : '—'}</strong></span>
                  <span>·</span>
                  <span>${zh ? '周' : 'Wk'} <strong style="color:${cw}">${pw != null ? `${pw}%` : '—'}</strong></span>
                </span>
              </div>
              <div class="sqc-bars">
                <div class="sqc-track" title="5h: ${p5 != null ? p5 + '%' : '—'}">
                  <div class="sqc-fill" style="width:${w5}%;background:${c5}"></div>
                </div>
                <div class="sqc-track" title="${zh ? '周限额' : 'Weekly'}: ${pw != null ? pw + '%' : '—'}">
                  <div class="sqc-fill" style="width:${ww}%;background:${cw}"></div>
                </div>
              </div>
            </div>
          `;
        })
        .join('')}</div>`;
    }

    root.innerHTML = headerHtml + bodyHtml;
  }

  function positionPopover(pop, root) {
    const rect = root.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    let left = rect.right + 10;
    let top = rect.bottom - (popRect.height || 240);
    if (left + (popRect.width || 264) > vw - 12) {
      left = Math.max(12, rect.left);
      top = Math.max(12, rect.top - (popRect.height || 240) - 8);
    }
    top = Math.max(12, Math.min(vh - (popRect.height || 240) - 12, top));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }

  function renderPopover() {
    const root = document.getElementById(ROOT_ID);
    if (!root || !popoverVisible) return;
    let pop = document.getElementById(POPOVER_ID);
    if (!pop) {
      pop = document.createElement('div');
      pop.id = POPOVER_ID;
      pop.setAttribute('data-sqc-root', '1');
      pop.setAttribute('data-agy-ext-root', 'sidebar-quota');
      pop.setAttribute('data-agy-powertools-root', 'ext-sidebar-quota');
      pop.addEventListener('mouseenter', () => {
        clearTimeout(hoverCloseTimer);
      });
      pop.addEventListener('mouseleave', () => {
        scheduleClosePopover();
      });
      document.body.appendChild(pop);
    }

    const zh = isZh();
    const groups = lastData || [];
    const sig = JSON.stringify({
      zh,
      lastUpdatedAt,
      groups: groups.map((g) => ({
        d: g.displayName,
        p5: g.b5h?.pct,
        r5: g.b5h?.resetTimeMs,
        pw: g.bWeekly?.pct,
        rw: g.bWeekly?.resetTimeMs
      })),
      minTick: Math.floor(Date.now() / 30000)
    });

    if (sig !== lastPopoverSig) {
      lastPopoverSig = sig;
      const renderBucket = (label, b) => {
        if (!b) return '';
        const color = toneColor(b.tone);
        const w = b.pct != null ? b.pct : 0;
        const pctStr = b.pct != null ? `${b.pct}%` : '—';
        let timeStr = '';
        if (b.resetTimeMs) {
          const exact = formatExactTime(b.resetTimeMs);
          timeStr = `${formatCountdown(b.resetTimeMs, zh)}${exact ? ` (${exact})` : ''}`;
        } else if (b.pct === 100) {
          timeStr = zh ? '满额可用（周期未开始）' : 'Full (cycle not started)';
        }
        return `
          <div class="sqc-pop-bucket">
            <div class="sqc-pop-bhead">
              <span>${label}</span>
              <strong style="color:${color}">${pctStr}</strong>
            </div>
            <div class="sqc-pop-track">
              <div class="sqc-fill" style="width:${w}%;background:${color};height:100%;border-radius:999px"></div>
            </div>
            ${timeStr ? `<div class="sqc-pop-btime">${escapeHtml(timeStr)}</div>` : ''}
          </div>
        `;
      };

      const body = groups.length
        ? groups
            .map(
              (g) => `
              <div class="sqc-pop-group">
                <div class="sqc-pop-gname">${escapeHtml(g.displayName)}</div>
                ${g.modelsText ? `<div class="sqc-pop-models">${escapeHtml(g.modelsText)}</div>` : ''}
                ${renderBucket(zh ? '5h 限额' : '5-Hour Limit', g.b5h)}
                ${renderBucket(zh ? '周限额' : 'Weekly Limit', g.bWeekly)}
              </div>
            `
            )
            .join('')
        : `<div class="sqc-empty">${zh ? '暂无配额数据' : 'No quota data yet'}</div>`;

      pop.innerHTML = `
        ${body}
        <div class="sqc-pop-foot">
          <span>${escapeHtml(formatUpdatedAgo(lastUpdatedAt, zh))}</span>
          <span>${zh ? '右上角可切换样式' : 'Toggle bar/ring above'}</span>
        </div>
      `;
    }

    positionPopover(pop, root);
    pop.setAttribute('data-open', '1');
  }

  function closePopover() {
    popoverVisible = false;
    const pop = document.getElementById(POPOVER_ID);
    if (pop) pop.remove();
  }

  function scheduleOpenPopover() {
    clearTimeout(hoverCloseTimer);
    clearTimeout(hoverOpenTimer);
    hoverOpenTimer = setTimeout(() => {
      if (disposed) return;
      popoverVisible = true;
      renderPopover();
    }, 150);
  }

  function scheduleClosePopover() {
    clearTimeout(hoverOpenTimer);
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = setTimeout(() => {
      closePopover();
    }, 180);
  }

  function ensureMounted() {
    if (disposed) return false;
    ensureStyle();

    const btn = document.querySelector('[data-testid="settings-button"]');
    const parent = btn?.parentElement;
    if (!btn || !parent) return false;

    if (observedParent !== parent) {
      resizeObserver?.disconnect();
      observedParent = parent;
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver((entries) => {
          const w = entries[0]?.contentRect?.width ?? parent.getBoundingClientRect().width;
          const nextCompact = w > 0 && w < 136;
          if (nextCompact !== compactMode) {
            compactMode = nextCompact;
            renderCard();
          }
        });
        resizeObserver.observe(parent);
      }
      const initialW = parent.getBoundingClientRect().width;
      compactMode = initialW > 0 && initialW < 136;
    }

    let root = document.getElementById(ROOT_ID);
    if (!root) {
      root = document.createElement('div');
      root.id = ROOT_ID;
      root.setAttribute('data-sqc-root', '1');
      root.setAttribute('data-agy-ext-root', 'sidebar-quota');
      root.setAttribute('data-agy-powertools-root', 'ext-sidebar-quota');
      root.addEventListener('click', (e) => {
        const actionEl = e.target?.closest?.('[data-sqc-action]');
        if (!actionEl) return;
        e.preventDefault();
        e.stopPropagation();
        const act = actionEl.getAttribute('data-sqc-action');
        if (act === 'toggle-mode') {
          setViewMode(getViewMode() === 'bar' ? 'ring' : 'bar');
          renderCard();
        } else if (act === 'refresh') {
          void fetchQuota(true);
        }
      });
      root.addEventListener('mouseenter', scheduleOpenPopover);
      root.addEventListener('mouseleave', scheduleClosePopover);
    }

    if (root.parentElement !== parent || root.nextElementSibling !== btn) {
      parent.insertBefore(root, btn);
    }

    renderCard();
    return true;
  }

  function tick() {
    if (disposed) return;
    ensureMounted();
    void fetchQuota(false);
  }

  const mountTimer = setInterval(tick, MOUNT_INTERVAL_MS);
  const timeTimer = setInterval(() => {
    if (!disposed && popoverVisible) renderPopover();
  }, TIME_INTERVAL_MS);

  globalThis.__sqcQuotaWidget = {
    hash: bundleHash,
    get healthy() {
      if (disposed) return false;
      const btn = document.querySelector('[data-testid="settings-button"]');
      const root = document.getElementById(ROOT_ID);
      return !btn || Boolean(root && root.isConnected);
    },
    get snapshot() {
      return {
        lastData,
        lastUpdatedAt,
        viewMode: getViewMode()
      };
    },
    refresh() {
      return fetchQuota(true);
    },
    dispose() {
      disposed = true;
      clearInterval(mountTimer);
      clearInterval(timeTimer);
      clearTimeout(hoverOpenTimer);
      clearTimeout(hoverCloseTimer);
      resizeObserver?.disconnect();
      resizeObserver = null;
      observedParent = null;
      document.getElementById(ROOT_ID)?.remove();
      document.getElementById(POPOVER_ID)?.remove();
      document.getElementById(STYLE_ID)?.remove();
      delete globalThis.__sqcQuotaWidget;
    }
  };

  tick();
})(typeof __SQC_HASH__ !== 'undefined' ? __SQC_HASH__ : 'dev');
