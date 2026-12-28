import {
  getModelVisual,
  renderCostTrendChart,
  renderQuotaHistoryChart,
  renderSubagentCompareChart,
  renderSubagentPieChart,
  renderSubagentAvgChart,
  resizeAllCharts,
} from "./charts.js";

const RAW_DATA_URL = "https://raw.githubusercontent.com/Balloon-356/usage-hub-site/data/data.json";
const API_DATA_URL = "https://api.github.com/repos/Balloon-356/usage-hub-site/contents/data.json?ref=data";
const JSDELIVR_DATA_URL = "https://cdn.jsdelivr.net/gh/Balloon-356/usage-hub-site@data/data.json";
const FASTLY_JSDELIVR_DATA_URL = "https://fastly.jsdelivr.net/gh/Balloon-356/usage-hub-site@data/data.json";
const CACHE_STORAGE_KEY = "usage_hub_public_data_v2";
const AUTO_REFRESH_MS = 5 * 60 * 1000;

const VENDOR_LABELS = {
  antigravity: "Antigravity",
  claude: "Claude",
  codex: "Codex",
};

const VENDOR_SHORT = {
  antigravity: "agy",
  claude: "claude",
  codex: "codex",
};

const AUTH_MODE_LABELS = {
  oauth: "订阅账号 (OAuth)",
  gateway: "中转网关 (Gateway)",
  api_key: "官方 API Key",
  custom_provider: "第三方 Provider",
};

const AUTH_MODE_SHORT = {
  oauth: "OAuth",
  gateway: "网关",
  api_key: "API Key",
  custom_provider: "第三方",
};

const AUTH_MODE_COLORS = {
  oauth: "#0284c7",
  gateway: "#7c3aed",
  api_key: "#ea580c",
  custom_provider: "#059669",
};

function authModeBadgeHtml(authMode) {
  const am = authMode || "oauth";
  const cls = am === "gateway" ? "pill-custom" : am === "api_key" ? "pill-warn" : am === "custom_provider" ? "pill-accent" : "pill-muted";
  return `<span class="pill ${cls}">${escHtml(AUTH_MODE_SHORT[am] || am)}</span>`;
}

function quotaWeightsBadgeHtml(weights) {
  if (!weights || typeof weights !== "object") return "";
  const entries = Object.entries(weights).filter(([, v]) => Number(v) > 0 && Math.abs(Number(v) - 1) > 1e-6);
  if (entries.length === 0) return "";
  const desc = entries.map(([m, w]) => `${m} ${Number(w)}×`).join(", ");
  const hasCarbon = entries.some(([m]) => m.includes("carbon"));
  const shortText = hasCarbon ? `Carbon ${Number(entries[0][1])}× 权重` : `含模型加权`;
  return `<span class="pill pill-accent" title="额度校准加权规则: ${escHtml(desc)}">${escHtml(shortText)}</span>`;
}

function inferAuthMode(account, pgroup = "official") {
  const low = String(account || "").trim().toLowerCase();
  const pg = String(pgroup || "official").trim().toLowerCase();
  if (low === "gateway" || low.startsWith("gateway/") || low.startsWith("gateway@")) return "gateway";
  if (low === "api-key" || low.startsWith("api-key/") || low.startsWith("api-key@")) return "api_key";
  if (pg.startsWith("custom:") || low === "deepseek") return "custom_provider";
  return "oauth";
}

const PROVENANCE_LABELS = {
  official_cli: "官方 CLI",
  statusline: "StatusLine",
  session_log: "会话日志",
  legacy_import: "历史导入",
};

const CAL_STATUS_MAP = {
  exact: { text: "精确实测", cls: "pill-ok" },
  calibrated: { text: "已标定", cls: "pill-ok" },
  preliminary: { text: "初步标定", cls: "pill-warn" },
  low_confidence: { text: "低置信度", cls: "pill-danger" },
  calibrating: { text: "标定中", cls: "pill-muted" },
  insufficient: { text: "样本不足", cls: "pill-muted" },
  no_data: { text: "无数据", cls: "pill-muted" },
};

const PRICE_STATUS_MAP = {
  official: { text: "官方", cls: "pill-ok" },
  estimated: { text: "估算", cls: "pill-warn" },
  unpriced: { text: "无公开价", cls: "pill-muted" },
};

const state = {
  data: null,
  activeTab: "overview",
  dirtyTabs: new Set(["overview", "models", "subagents", "projects"]),
  lastFiltered: null,
  isLoading: false,
  trendStackBy: "vendor", // vendor | account | model | subagent
  tokenStackBy: "vendor", // vendor | account | model | subagent | toktype
  calWindow: "7d",
  quotaWindowScope: "total", // total (weekly/budget) | 5h | all
  subCompareDim: "vendor",
  deselectedBuckets: new Set(), // buckets explicitly unchecked by user
  expandedModels: new Set(),
  expandedSessions: new Set(),
  modelSearch: "",
  sessionSearch: "",
  projectSearch: "",
  sort: {
    models: { key: "cost", dir: "desc" },
    subagents: { key: "cost", dir: "desc" },
    projects: { key: "cost", dir: "desc" },
    sessions: { key: "cost_total", dir: "desc" },
  },
  filters: {
    timePreset: "7d", // 24h | 3d | 7d | 14d | 30d | all | custom
    customStart: "",
    customEnd: "",
    vendors: new Set(), // empty = all
    authModes: new Set(), // empty = all
    accounts: new Set(), // empty = all
    projects: new Set(), // empty = all
    hosts: null, // initialized from default_host on first data load
    subagentMode: "all", // all | main | sub
  },
  derived: {
    accountVendors: new Map(),
    accountAuthModes: new Map(), // account -> Set(authMode)
    vaAuthModes: new Map(), // "vendor|account" -> Set(authMode)
    heavySet: new Set(),
    bucketWindowType: new Map(),
    hostAccounts: new Map(), // host -> Set("vendor|account")
  },
};

// ==================== Formatting & Time Utilities ====================

function escHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtUsd(val, allowZero = true) {
  if (val == null || Number.isNaN(val)) return "—";
  if (!allowZero && val === 0) return "$0.00";
  const abs = Math.abs(val);
  if (abs > 0 && abs < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtTokens(n) {
  const v = Number(n) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return v.toLocaleString("en-US");
}

function fmtInt(n) {
  return Math.round(Number(n) || 0).toLocaleString("en-US");
}

function fmtPct(p, digits = 1) {
  if (p == null || Number.isNaN(p)) return "—";
  return `${Number(p).toFixed(digits)}%`;
}

function fmtShanghaiDateTime(tsSec, withSeconds = false) {
  if (!tsSec) return "—";
  const d = new Date((tsSec + 28800) * 1000);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  if (!withSeconds) return `${y}/${mo}/${da} ${hh}:${mi}`;
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${y}/${mo}/${da} ${hh}:${mi}:${ss}`;
}

function fmtShanghaiShort(tsSec) {
  if (!tsSec) return "—";
  const d = new Date((tsSec + 28800) * 1000);
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return `${mo}/${da} ${hh}:${mi}`;
}

function toShanghaiDateStr(tsSec) {
  // Returns YYYY-MM-DD in Asia/Shanghai (UTC+8, no DST)
  const d = new Date((tsSec + 28800) * 1000);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

function toShanghaiHourKey(tsSec) {
  const d = new Date((tsSec + 28800) * 1000);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${y}-${mo}-${da} ${hh}:00`;
}

function shanghaiDateStartSec(dateStr) {
  if (!dateStr) return null;
  const ms = Date.parse(`${dateStr}T00:00:00+08:00`);
  return Number.isNaN(ms) ? null : ms / 1000;
}

function shanghaiDateEndSec(dateStr) {
  if (!dateStr) return null;
  const ms = Date.parse(`${dateStr}T23:59:59+08:00`);
  return Number.isNaN(ms) ? null : ms / 1000;
}

function fmtRelativeAge(tsSec) {
  if (!tsSec) return "未知";
  const diff = Math.max(0, Date.now() / 1000 - tsSec);
  if (diff < 60) return "刚刚";
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return `${Math.floor(diff / 86400)} 天前`;
}

function fmtCountdown(resetTs, provenance, vendor) {
  if (!resetTs) return { text: "重置时间未知", stale: false };
  const nowSec = Date.now() / 1000;
  const diff = resetTs - nowSec;
  if (diff <= 0) {
    if (provenance === "session_log" || vendor === "codex") {
      return { text: "已过重置时间，待下次调用更新", stale: true };
    }
    return { text: "已过重置时间，待下次同步", stale: true };
  }
  const mins = Math.floor(diff / 60);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const remMins = mins % 60;
  let dur = "";
  if (days > 0) dur = `${days}天 ${hours}h`;
  else if (hours > 0) dur = `${hours}h ${remMins}m`;
  else dur = `${Math.max(1, remMins)}m`;
  return { text: `${dur} 后重置 (${fmtShanghaiShort(resetTs)})`, stale: false };
}

function vendorBadgeHtml(vendor) {
  const label = VENDOR_LABELS[vendor] || vendor || "未知";
  return `<span class="vendor-badge vendor-${escHtml(vendor)}">${escHtml(label)}</span>`;
}

function modelVisualFor(family, vendorHint = "") {
  const pModels = state.data?.pricing?.models || {};
  const spec = lookupPriceSpec(family, pModels);
  return getModelVisual(family, spec, vendorHint);
}

function modelSwatchHtml(vis) {
  return `<span class="model-swatch model-swatch-${escHtml(vis.provider)}" style="background-color:${escHtml(vis.color)};" title="${escHtml(vis.label)} · ${escHtml(vis.provider)}"></span>`;
}

// ==================== Data Fetching ====================

function isLocalPreview() {
  const h = window.location.hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || window.location.protocol === "file:";
}

function readCachedData() {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.cube)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedData(json) {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(json));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 8500) {
  const hasAbort = typeof AbortController !== "undefined";
  const controller = hasAbort ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, controller ? { ...options, signal: controller.signal } : options);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return await resp.json();
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`请求超时 (>${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchJsonData(forceDirect = false) {
  const local = isLocalPreview();
  const sourceBadge = document.getElementById("source-badge");

  if (local) {
    const url = forceDirect ? `./data.json?t=${Date.now()}` : "./data.json";
    const json = await fetchJsonWithTimeout(url, { cache: "no-store" }, 8000);
    sourceBadge.textContent = "数据源: 本地预览";
    sourceBadge.className = "pill pill-accent";
    return json;
  }

  const tsBust = Date.now();
  const candidates = forceDirect
    ? [
        {
          name: "GitHub API 直连",
          cls: "pill pill-ok",
          url: `${API_DATA_URL}&_=${tsBust}`,
          opts: { headers: { Accept: "application/vnd.github.raw" }, cache: "no-store" },
          timeout: 6500,
        },
        {
          name: "GitHub Raw",
          cls: "pill pill-muted",
          url: `${RAW_DATA_URL}?t=${tsBust}`,
          opts: { cache: "no-store" },
          timeout: 8500,
        },
        {
          name: "jsDelivr 备源",
          cls: "pill pill-warn",
          url: JSDELIVR_DATA_URL,
          opts: { cache: "default" },
          timeout: 8000,
        },
        {
          name: "Fastly jsDelivr 备源",
          cls: "pill pill-warn",
          url: FASTLY_JSDELIVR_DATA_URL,
          opts: { cache: "default" },
          timeout: 8000,
        },
      ]
    : [
        {
          name: "GitHub Raw",
          cls: "pill pill-muted",
          url: RAW_DATA_URL,
          opts: { cache: "default" },
          timeout: 8000,
        },
        {
          name: "GitHub API 直连",
          cls: "pill pill-ok",
          url: API_DATA_URL,
          opts: { headers: { Accept: "application/vnd.github.raw" }, cache: "default" },
          timeout: 7000,
        },
        {
          name: "jsDelivr 备源",
          cls: "pill pill-warn",
          url: JSDELIVR_DATA_URL,
          opts: { cache: "default" },
          timeout: 8000,
        },
        {
          name: "Fastly jsDelivr 备源",
          cls: "pill pill-warn",
          url: FASTLY_JSDELIVR_DATA_URL,
          opts: { cache: "default" },
          timeout: 8000,
        },
      ];

  const errs = [];
  for (const c of candidates) {
    try {
      const json = await fetchJsonWithTimeout(c.url, c.opts, c.timeout);
      sourceBadge.textContent = `数据源: ${c.name}`;
      sourceBadge.className = c.cls;
      return json;
    } catch (err) {
      errs.push(`${c.name}: ${err?.message || err}`);
      console.warn(`Data source failed [${c.name}]:`, err);
    }
  }

  throw new Error(`所有远端数据源均拉取失败 (${errs.join("；")})`);
}

function showBanner(msg, type = "error") {
  const el = document.getElementById("global-banner");
  if (!msg) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  el.className = `global-banner ${type}`;
  el.textContent = msg;
  el.classList.remove("hidden");
}

function updateHeaderFreshness(data) {
  const genEl = document.getElementById("generated-at");
  const badge = document.getElementById("freshness-badge");
  if (!data?.generated_at) {
    genEl.textContent = "更新时间: —";
    badge.textContent = "无时间戳";
    badge.className = "pill pill-muted";
    return;
  }
  const ageSec = Math.max(0, Date.now() / 1000 - data.generated_at);
  genEl.textContent = `生成于 ${fmtShanghaiDateTime(data.generated_at, true)} (UTC+8)`;

  if (ageSec <= 20 * 60) {
    badge.textContent = `新鲜 (${fmtRelativeAge(data.generated_at)})`;
    badge.className = "pill pill-ok";
  } else if (ageSec <= 2 * 3600) {
    badge.textContent = `较新 (${fmtRelativeAge(data.generated_at)})`;
    badge.className = "pill pill-warn";
  } else {
    badge.textContent = `偏旧 (${fmtRelativeAge(data.generated_at)})`;
    badge.className = "pill pill-danger";
  }
}

async function loadData(forceDirect = false) {
  if (state.isLoading) return;
  state.isLoading = true;
  const btn = document.getElementById("btn-refresh");
  btn.disabled = true;
  btn.classList.add("spinning");

  // Instant first paint from localStorage cache while fresh fetch runs in background
  if (!state.data && !isLocalPreview()) {
    const cached = readCachedData();
    if (cached) {
      const sourceBadge = document.getElementById("source-badge");
      sourceBadge.textContent = "数据源: 本地缓存（后台更新中）";
      sourceBadge.className = "pill pill-muted";
      onDataLoaded(cached);
    }
  }

  try {
    const json = await fetchJsonData(forceDirect);
    if (!isLocalPreview()) writeCachedData(json);
    onDataLoaded(json);
    showBanner(null);
  } catch (err) {
    console.error(err);
    if (state.data) {
      showBanner(`远端更新失败（${err.message}），当前继续展示已加载/缓存的数据；可稍后点击「立即刷新」重试。`, "warn");
    } else {
      showBanner(`数据加载失败: ${err.message}。请检查网络后点击「立即刷新」重试。`, "error");
      const badge = document.getElementById("freshness-badge");
      badge.textContent = "加载失败";
      badge.className = "pill pill-danger";
    }
  } finally {
    state.isLoading = false;
    btn.disabled = false;
    btn.classList.remove("spinning");
  }
}

function onDataLoaded(json) {
  state.data = json;
  const dicts = json.dicts || {};
  const vendors = dicts.vendors || [];
  const accounts = dicts.accounts || [];
  const hosts = dicts.hosts || [];

  // Derive account -> vendors, authModes, host -> accounts, and bucket window types
  const accVendors = new Map();
  const accAuthModes = new Map();
  const vaAuthModes = new Map();
  const hostAccounts = new Map();
  const pgroups = dicts.provider_groups || [];
  const authModesDict = dicts.auth_modes || [];

  const registerPairMeta = (v, a, am) => {
    if (!v || !a) return;
    if (!accVendors.has(a)) accVendors.set(a, new Set());
    accVendors.get(a).add(v);
    if (!accAuthModes.has(a)) accAuthModes.set(a, new Set());
    accAuthModes.get(a).add(am);
    const vaKey = `${v}|${a}`;
    if (!vaAuthModes.has(vaKey)) vaAuthModes.set(vaKey, new Set());
    vaAuthModes.get(vaKey).add(am);
  };

  for (const acc of accounts) {
    accVendors.set(acc, new Set());
    accAuthModes.set(acc, new Set());
  }
  for (const m of json.accounts_meta || []) {
    if (m.vendor && m.account) {
      registerPairMeta(m.vendor, m.account, m.auth_mode || inferAuthMode(m.account));
    }
  }
  for (const row of json.cube || []) {
    const v = vendors[row[2]];
    const a = accounts[row[3]];
    const h = hosts[row[4]];
    const pg = pgroups[row[9]] || "official";
    const am = row.length > 18 && authModesDict[row[18]] ? authModesDict[row[18]] : inferAuthMode(a, pg);
    if (a && v) {
      registerPairMeta(v, a, am);
      const vaKey = `${v}|${a}`;
      if (h) {
        if (!hostAccounts.has(h)) hostAccounts.set(h, new Set());
        hostAccounts.get(h).add(vaKey);
      }
    }
  }
  const bucketWindowType = new Map();
  for (const q of json.quotas?.latest || []) {
    if (q.account && q.vendor) {
      registerPairMeta(q.vendor, q.account, q.auth_mode || inferAuthMode(q.account));
      const bKey = `${q.vendor}|${q.account}|${q.bucket_id}`;
      bucketWindowType.set(bKey, q.window_type || "");
    }
  }
  state.derived.accountVendors = accVendors;
  state.derived.accountAuthModes = accAuthModes;
  state.derived.vaAuthModes = vaAuthModes;
  state.derived.heavySet = new Set(json.pricing?.heavy_models || []);
  state.derived.bucketWindowType = bucketWindowType;
  state.derived.hostAccounts = hostAccounts;

  // Initialize default hosts filter once on load
  if (state.filters.hosts === null) {
    const defHost = json.default_host || "wsl";
    if (hosts.includes(defHost)) {
      state.filters.hosts = new Set([defHost]);
    } else {
      state.filters.hosts = new Set(hosts);
    }
  }

  syncDateInputsFromPreset();
  updateHeaderFreshness(json);
  pruneSelectedAccounts();
  renderFilterControls();
  renderAll();
}

// ==================== Filter Time Window & Cube Slicing ====================

function getTimeBounds() {
  const data = state.data;
  const refNow = data?.generated_at || Date.now() / 1000;
  const preset = state.filters.timePreset;

  if (preset === "all") {
    return { startTs: -Infinity, endTs: Infinity, spanHours: Infinity };
  }
  if (preset === "custom") {
    const s = shanghaiDateStartSec(state.filters.customStart);
    const e = shanghaiDateEndSec(state.filters.customEnd);
    const startTs = s ?? -Infinity;
    const endTs = e ?? Infinity;
    const spanHours = Number.isFinite(startTs) && Number.isFinite(endTs) ? Math.max(1, (endTs - startTs) / 3600) : Infinity;
    return { startTs, endTs, spanHours };
  }

  const hoursMap = { "24h": 24, "3d": 72, "7d": 168, "14d": 336, "30d": 720 };
  const hours = hoursMap[preset] || 168;
  return {
    startTs: refNow - hours * 3600,
    endTs: refNow,
    spanHours: hours,
  };
}

function syncDateInputsFromPreset() {
  const startEl = document.getElementById("date-start");
  const endEl = document.getElementById("date-end");
  if (state.filters.timePreset === "custom") return;

  const { startTs, endTs } = getTimeBounds();
  if (Number.isFinite(startTs) && Number.isFinite(endTs)) {
    startEl.value = toShanghaiDateStr(startTs);
    endEl.value = toShanghaiDateStr(endTs);
  } else {
    startEl.value = "";
    endEl.value = "";
  }
}

function filterCubeRows() {
  const data = state.data;
  if (!data || !Array.isArray(data.cube)) return { rows: [], bounds: getTimeBounds() };

  const dicts = data.dicts || {};
  const vendors = dicts.vendors || [];
  const accounts = dicts.accounts || [];
  const hosts = dicts.hosts || [];
  const projects = dicts.projects || [];
  const pgroups = dicts.provider_groups || [];
  const authModesDict = dicts.auth_modes || [];

  const bounds = getTimeBounds();
  const f = state.filters;

  // Precompute index bitmasks/sets for fast inner loop
  const allowVendor = new Set(
    vendors.map((v, i) => (f.vendors.size === 0 || f.vendors.has(v) ? i : -1)).filter((i) => i >= 0)
  );
  const allowAuthMode = new Set(
    authModesDict.map((m, i) => (f.authModes.size === 0 || f.authModes.has(m) ? i : -1)).filter((i) => i >= 0)
  );
  const allowAccount = new Set(
    accounts.map((a, i) => (f.accounts.size === 0 || f.accounts.has(a) ? i : -1)).filter((i) => i >= 0)
  );
  const allowHost = new Set(
    hosts.map((h, i) => (f.hosts && f.hosts.has(h) ? i : -1)).filter((i) => i >= 0)
  );
  const allowProject = new Set(
    projects.map((p, i) => (f.projects.size === 0 || f.projects.has(p) ? i : -1)).filter((i) => i >= 0)
  );

  const subMode = f.subagentMode; // all | main | sub
  const rows = [];

  for (const r of data.cube) {
    const bucketTs = r[0];
    const gran = r[1];
    const dur = gran === 1 ? 3600 : 86400;
    if (bucketTs + dur <= bounds.startTs || bucketTs > bounds.endTs) continue;
    if (!allowVendor.has(r[2])) continue;
    if (!allowAccount.has(r[3])) continue;
    if (!allowHost.has(r[4])) continue;
    if (!allowProject.has(r[5])) continue;
    if (subMode === "main" && r[8] !== 0) continue;
    if (subMode === "sub" && r[8] !== 1) continue;
    if (f.authModes.size > 0) {
      if (r.length > 18 && authModesDict.length > 0) {
        if (!allowAuthMode.has(r[18])) continue;
      } else {
        const inferred = inferAuthMode(accounts[r[3]], pgroups[r[9]]);
        if (!f.authModes.has(inferred)) continue;
      }
    }
    rows.push(r);
  }

  return { rows, bounds };
}

function lookupPriceSpec(family, pModels) {
  if (!family || !pModels) return null;
  if (pModels[family]) return pModels[family];
  let bestKey = null;
  for (const k of Object.keys(pModels)) {
    if (family.startsWith(k) && family.length > k.length && family[k.length] === "-") {
      if (bestKey === null || k.length > bestKey.length) {
        bestKey = k;
      }
    }
  }
  return bestKey !== null ? pModels[bestKey] : null;
}

function isHeavyModel(family) {
  if (state.derived.heavySet.has(family)) return true;
  return lookupPriceSpec(family, state.data?.pricing?.models)?.tier === "heavy";
}

function isCustomProvider(pgroup) {
  return String(pgroup || "").startsWith("custom:");
}

function filterSessions() {
  const data = state.data;
  if (!data || !Array.isArray(data.sessions)) return [];

  const bounds = getTimeBounds();
  const f = state.filters;
  const pModels = data.pricing?.models || {};
  const q = state.sessionSearch.trim().toLowerCase();

  return data.sessions.filter((s) => {
    if (s.ts_end < bounds.startTs || s.ts_start > bounds.endTs) return false;
    if (f.vendors.size > 0 && !f.vendors.has(s.vendor)) return false;
    if (f.authModes.size > 0) {
      const sam = s.auth_mode || inferAuthMode(s.account);
      if (!f.authModes.has(sam)) return false;
    }
    if (f.accounts.size > 0 && !f.accounts.has(s.account)) return false;
    if (f.hosts && !f.hosts.has(s.host)) return false;
    if (f.projects.size > 0 && !f.projects.has(s.project)) return false;

    if (f.subagentMode === "sub" && (s.req_sub || 0) <= 0) return false;
    if (f.subagentMode === "main" && (s.req_total || 0) - (s.req_sub || 0) <= 0) return false;

    if (q) {
      const sidMatch = String(s.sid || "").toLowerCase().includes(q);
      const projMatch = String(s.project || "").toLowerCase().includes(q);
      if (!sidMatch && !projMatch) return false;
    }
    return true;
  });
}

// ==================== Filter UI Rendering ====================

function getVisibleAccounts() {
  const dicts = state.data?.dicts || {};
  const accounts = dicts.accounts || [];
  const f = state.filters;
  const selectedVendors = f.vendors;
  const selectedAuthModes = f.authModes;

  return accounts.filter((a) => {
    const accVendors = state.derived.accountVendors.get(a);
    const allVendors = Array.from(accVendors || []);
    const matchingVendors =
      selectedVendors.size > 0
        ? allVendors.filter((v) => selectedVendors.has(v))
        : allVendors;

    if (selectedVendors.size > 0 && matchingVendors.length === 0) {
      return false;
    }

    if (selectedAuthModes.size > 0) {
      let matchedMode = false;
      const checkVendors = matchingVendors.length > 0 ? matchingVendors : allVendors;
      for (const v of checkVendors) {
        const modes = state.derived.vaAuthModes.get(`${v}|${a}`);
        if (modes) {
          for (const m of modes) {
            if (selectedAuthModes.has(m)) {
              matchedMode = true;
              break;
            }
          }
        }
        if (matchedMode) break;
      }
      if (!matchedMode && checkVendors.length === 0) {
        const modes = state.derived.accountAuthModes.get(a);
        if (modes) {
          for (const m of modes) {
            if (selectedAuthModes.has(m)) {
              matchedMode = true;
              break;
            }
          }
        }
      }
      if (!matchedMode) return false;
    }

    return true;
  });
}

function pruneSelectedAccounts() {
  if (state.filters.accounts.size === 0) return;
  const visible = new Set(getVisibleAccounts());
  for (const acc of Array.from(state.filters.accounts)) {
    if (!visible.has(acc)) {
      state.filters.accounts.delete(acc);
    }
  }
}

function renderFilterControls() {
  const data = state.data;
  if (!data) return;
  const dicts = data.dicts || {};
  const f = state.filters;

  pruneSelectedAccounts();

  // Time preset buttons
  document.querySelectorAll("#time-presets .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.preset === f.timePreset);
  });

  // Subagent mode buttons
  document.querySelectorAll("#subagent-mode .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === f.subagentMode);
  });

  // Vendors
  const vendorContainer = document.getElementById("vendor-chips");
  const vendors = dicts.vendors || [];
  const allVendorsActive = f.vendors.size === 0;
  vendorContainer.innerHTML = [
    `<button type="button" class="chip ${allVendorsActive ? "active" : ""}" data-vendor="__ALL__">全部</button>`,
    ...vendors.map((v) => {
      const active = f.vendors.has(v);
      return `<button type="button" class="chip chip-vendor-${escHtml(v)} ${active ? "active" : ""}" data-vendor="${escHtml(v)}">${escHtml(VENDOR_LABELS[v] || v)}</button>`;
    }),
  ].join("");

  // Auth Modes (parallel to Vendors & Accounts)
  const authModeContainer = document.getElementById("auth-mode-chips");
  if (authModeContainer) {
    const authModes = (dicts.auth_modes && dicts.auth_modes.length > 0)
      ? dicts.auth_modes
      : ["oauth", "gateway", "api_key", "custom_provider"];
    const allModesActive = f.authModes.size === 0;
    authModeContainer.innerHTML = [
      `<button type="button" class="chip ${allModesActive ? "active" : ""}" data-authmode="__ALL__">全部</button>`,
      ...authModes.map((m) => {
        const active = f.authModes.has(m);
        return `<button type="button" class="chip ${active ? "active" : ""}" data-authmode="${escHtml(m)}">${escHtml(AUTH_MODE_LABELS[m] || m)}</button>`;
      }),
    ].join("");
  }

  // Accounts (filtered by selected vendors, auth modes & custom-provider toggle)
  const accContainer = document.getElementById("account-chips");
  const accounts = getVisibleAccounts();
  const allAccountsActive = f.accounts.size === 0;
  accContainer.innerHTML = [
    `<button type="button" class="chip ${allAccountsActive ? "active" : ""}" data-account="__ALL__">全部</button>`,
    ...accounts.map((a) => {
      const active = f.accounts.has(a);
      const rawVs = Array.from(state.derived.accountVendors.get(a) || []);
      const vs = f.vendors.size > 0 ? rawVs.filter((v) => f.vendors.has(v)) : rawVs;
      const prefix = vs.map((v) => VENDOR_SHORT[v] || v).join("/");
      const prefixHtml = prefix ? `<span class="chip-prefix">${escHtml(prefix)}</span>` : "";
      return `<button type="button" class="chip ${active ? "active" : ""}" data-account="${escHtml(a)}">${prefixHtml}${escHtml(a)}</button>`;
    }),
  ].join("");

  // Hosts
  const hostContainer = document.getElementById("host-chips");
  const hosts = dicts.hosts || [];
  const allHostsActive = f.hosts && hosts.length > 0 && hosts.every((h) => f.hosts.has(h));
  hostContainer.innerHTML = [
    `<button type="button" class="chip ${allHostsActive ? "active" : ""}" data-host="__ALL__">全部</button>`,
    ...hosts.map((h) => {
      const active = f.hosts ? f.hosts.has(h) : false;
      const defTag = h === data.default_host ? ` <span class="chip-prefix">默认</span>` : "";
      return `<button type="button" class="chip ${active ? "active" : ""}" data-host="${escHtml(h)}">${escHtml(h)}${defTag}</button>`;
    }),
  ].join("");

  renderProjectDropdownOptions();
}

function renderProjectDropdownOptions() {
  const projects = state.data?.dicts?.projects || [];
  const f = state.filters;
  const q = state.projectSearch.trim().toLowerCase();

  const labelEl = document.getElementById("project-dropdown-label");
  if (f.projects.size === 0) {
    labelEl.textContent = `全部项目 (${projects.length})`;
  } else if (f.projects.size === 1) {
    labelEl.textContent = Array.from(f.projects)[0];
  } else {
    labelEl.textContent = `已选 ${f.projects.size} 个项目`;
  }

  const listEl = document.getElementById("project-options");
  const filtered = projects.filter((p) => !q || String(p).toLowerCase().includes(q));
  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="muted-text" style="padding:10px;font-size:13px;">无匹配项目</div>`;
    return;
  }
  listEl.innerHTML = filtered
    .map((p) => {
      const checked = f.projects.has(p) ? "checked" : "";
      return `<label class="dropdown-opt">
        <input type="checkbox" value="${escHtml(p)}" ${checked} />
        <span class="dropdown-opt-name" title="${escHtml(p)}">${escHtml(p)}</span>
      </label>`;
    })
    .join("");
}

function classifyBucketScope(seriesKey, windowTypeHint = "") {
  const wt = (windowTypeHint || state.derived.bucketWindowType.get(seriesKey) || "").toLowerCase();
  if (wt === "5h") return "5h";
  if (wt === "weekly" || wt === "budget_weekly_usd") return "total";
  const bucketId = (seriesKey.split("|")[2] || "").toLowerCase();
  if (bucketId === "5h" || bucketId.endsWith("-5h") || bucketId.includes("5h")) return "5h";
  return "total";
}

function matchesQuotaWindowScope(seriesKey, windowTypeHint = "") {
  if (state.quotaWindowScope === "all") return true;
  return classifyBucketScope(seriesKey, windowTypeHint) === state.quotaWindowScope;
}

function computeActiveVendorAccounts(rows) {
  const dicts = state.data?.dicts || {};
  const vendors = dicts.vendors || [];
  const accounts = dicts.accounts || [];
  const active = new Set();
  for (const r of rows || []) {
    const v = vendors[r[2]];
    const a = accounts[r[3]];
    if (v && a) active.add(`${v}|${a}`);
  }
  return active;
}

function matchesQuotaEntity(vendor, account, activeProjectPairs, authModeHint = "") {
  const f = state.filters;
  if (f.vendors.size > 0 && !f.vendors.has(vendor)) return false;
  if (f.accounts.size > 0 && !f.accounts.has(account)) return false;
  const vaKey = `${vendor}|${account}`;
  if (f.authModes.size > 0) {
    const am = authModeHint || Array.from(state.derived.vaAuthModes.get(vaKey) || [])[0] || inferAuthMode(account);
    if (!f.authModes.has(am)) return false;
  }
  if (!f.includeCustom && state.derived.customOnlyAccounts.has(vaKey)) return false;

  if (f.hosts) {
    if (f.hosts.size === 0) return false;
    const defHost = state.data?.default_host || "wsl";
    if (!f.hosts.has(defHost)) {
      let onSelectedHost = false;
      for (const h of f.hosts) {
        if (state.derived.hostAccounts.get(h)?.has(vaKey)) {
          onSelectedHost = true;
          break;
        }
      }
      if (!onSelectedHost) return false;
    }
  }

  if (f.projects.size > 0 && activeProjectPairs && !activeProjectPairs.has(vaKey)) {
    return false;
  }
  return true;
}

function getMatchingQuotaSeriesKeys(activeProjectPairs) {
  const seriesMap = state.data?.quotas?.series || {};
  return Object.keys(seriesMap).filter((k) => {
    const [vendor, account] = k.split("|");
    if (!matchesQuotaEntity(vendor, account, activeProjectPairs)) return false;
    if (!matchesQuotaWindowScope(k)) return false;
    return true;
  });
}

function renderBucketDropdownOptions(availableKeys) {
  const listEl = document.getElementById("bucket-options");
  const labelEl = document.getElementById("bucket-dropdown-label");
  const visibleSelected = availableKeys.filter((k) => !state.deselectedBuckets.has(k));

  labelEl.textContent =
    availableKeys.length === 0
      ? "无匹配曲线"
      : visibleSelected.length === availableKeys.length
        ? `全部桶 (${availableKeys.length})`
        : `已选 ${visibleSelected.length}/${availableKeys.length} 桶`;

  if (availableKeys.length === 0) {
    listEl.innerHTML = `<div class="muted-text" style="padding:10px;font-size:13px;">当前筛选下无额度序列</div>`;
    return;
  }

  listEl.innerHTML = availableKeys
    .map((k) => {
      const [vendor, account, bucketId] = k.split("|");
      const checked = !state.deselectedBuckets.has(k) ? "checked" : "";
      const text = `${VENDOR_SHORT[vendor] || vendor} · ${account} · ${bucketId}`;
      return `<label class="dropdown-opt">
        <input type="checkbox" value="${escHtml(k)}" ${checked} />
        <span class="dropdown-opt-name" title="${escHtml(text)}">${escHtml(text)}</span>
      </label>`;
    })
    .join("");
}

// ==================== Master Render Dispatcher ====================

function renderActiveTab() {
  if (!state.data || !state.lastFiltered) return;
  const tab = state.activeTab;
  if (!state.dirtyTabs.has(tab)) return;
  const { rows, bounds } = state.lastFiltered;
  state.dirtyTabs.delete(tab);
  if (tab === "overview") renderOverview(rows, bounds);
  else if (tab === "models") renderModelLedger(rows);
  else if (tab === "subagents") renderSubagentView(rows);
  else if (tab === "projects") renderProjectsAndSessionsView(rows);
}

function renderAll() {
  if (!state.data) return;
  const filtered = filterCubeRows();
  state.lastFiltered = filtered;
  const { rows } = filtered;

  // Update summary pill in filter bar
  let totalReqs = 0;
  let totalCost = 0;
  for (const r of rows) {
    totalReqs += r[11] || 0;
    totalCost += Number(r[17]) || 0;
  }
  document.getElementById("filter-summary").textContent =
    `匹配 ${fmtInt(rows.length)} 桶 · ${fmtInt(totalReqs)} 次调用 · ${fmtUsd(totalCost)}`;

  state.dirtyTabs = new Set(["overview", "models", "subagents", "projects"]);
  renderActiveTab();
}

// ==================== TAB 1: OVERVIEW ====================

function renderOverview(rows, bounds) {
  const data = state.data;
  const dicts = data.dicts || {};
  const pstatuses = dicts.price_statuses || [];
  const vendors = dicts.vendors || [];
  const accounts = dicts.accounts || [];
  const models = dicts.models || [];
  const pgroups = dicts.provider_groups || [];
  const authModesDict = dicts.auth_modes || [];

  // Aggregate KPI totals
  let costTotal = 0;
  let costOfficial = 0;
  let costEstimated = 0;
  let unpricedReqs = 0;
  let inpUncached = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let outTokens = 0;
  let reqTotal = 0;
  let sessTotal = 0;
  let subCost = 0;
  let subReqs = 0;
  let mainCost = 0;

  for (const r of rows) {
    const req = r[11] || 0;
    const sess = r[12] || 0;
    const inp = r[13] || 0;
    const cr = r[14] || 0;
    const cw = r[15] || 0;
    const out = r[16] || 0;
    const cost = Number(r[17]) || 0;
    const ps = pstatuses[r[10]];

    reqTotal += req;
    sessTotal += sess;
    inpUncached += inp;
    cacheRead += cr;
    cacheWrite += cw;
    outTokens += out;
    costTotal += cost;

    if (ps === "official") costOfficial += cost;
    else if (ps === "estimated") costEstimated += cost;
    else if (ps === "unpriced") unpricedReqs += req;

    if (r[8] === 1) {
      subCost += cost;
      subReqs += req;
    } else {
      mainCost += cost;
    }
  }

  const totalTokens = inpUncached + cacheRead + cacheWrite + outTokens;
  const totalInput = inpUncached + cacheRead + cacheWrite;
  const cacheHitPct = totalInput > 0 ? (cacheRead / totalInput) * 100 : null;
  const subCostPct = costTotal > 0 ? (subCost / costTotal) * 100 : null;
  const avgCallCost = reqTotal > 0 ? costTotal / reqTotal : null;

  document.getElementById("overview-kpis").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label"><span>等效 API 总费用</span><span class="pill pill-accent">USD</span></div>
      <div class="kpi-value">${fmtUsd(costTotal)}</div>
      <div class="kpi-sub">官方 ${fmtUsd(costOfficial)} · 估算 ${fmtUsd(costEstimated)}${unpricedReqs > 0 ? ` · 未定价 ${fmtInt(unpricedReqs)} 次` : ""}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>总 Token 消耗</span></div>
      <div class="kpi-value">${fmtTokens(totalTokens)}</div>
      <div class="kpi-sub">入 ${fmtTokens(inpUncached)} · 缓读 ${fmtTokens(cacheRead)} · 缓写 ${fmtTokens(cacheWrite)} · 出 ${fmtTokens(outTokens)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>缓存命中率</span></div>
      <div class="kpi-value">${cacheHitPct == null ? "—" : fmtPct(cacheHitPct)}</div>
      <div class="kpi-sub">缓读 ${fmtTokens(cacheRead)} / 总输入 ${fmtTokens(totalInput)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>调用次数 &amp; 会话桶</span></div>
      <div class="kpi-value">${fmtInt(reqTotal)}</div>
      <div class="kpi-sub">${fmtInt(sessTotal)} 个会话桶 · 单次均价 ${fmtUsd(avgCallCost)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>子 Agent 费用占比</span></div>
      <div class="kpi-value">${subCostPct == null ? "—" : fmtPct(subCostPct)}</div>
      <div class="kpi-sub">子 ${fmtUsd(subCost)} (${fmtInt(subReqs)} 次) · 主 ${fmtUsd(mainCost)}</div>
    </div>
  `;

  // Charts 1 & 2: Separate Equivalent API Cost Trend & Token Consumption Trend
  const useHourly = bounds.spanHours <= 72 && rows.some((r) => r[1] === 1);
  const granLabel = useHourly ? "按小时堆叠" : "按天堆叠";
  document.getElementById("cost-trend-subtitle").textContent = `${granLabel} · 等效 API 费用 USD (Asia/Shanghai)`;
  document.getElementById("token-trend-subtitle").textContent = `${granLabel} · Token 数量 (Asia/Shanghai)`;

  document.querySelectorAll("#trend-stack-by .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.stack === state.trendStackBy);
  });
  document.querySelectorAll("#token-stack-by .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.stack === state.tokenStackBy);
  });

  const TOK_COMPONENT_COLORS = {
    "缓存读": "#0284c7",
    "未缓存输入": "#ea580c",
    "缓存写": "#eab308",
    "输出 (含思考)": "#059669",
  };
  const TOK_COMPONENT_ORDER = ["未缓存输入", "缓存写", "输出 (含思考)", "缓存读"];

  function buildTrendPayload(metric, stackBy) {
    const bucketMap = new Map();
    const seriesTotals = new Map();

    for (const r of rows) {
      const tKey = useHourly && r[1] === 1 ? toShanghaiHourKey(r[0]) : toShanghaiDateStr(r[0]);
      if (!bucketMap.has(tKey)) bucketMap.set(tKey, new Map());
      const m = bucketMap.get(tKey);

      if (metric === "tokens" && stackBy === "toktype") {
        const parts = [
          ["未缓存输入", r[13] || 0],
          ["缓存读", r[14] || 0],
          ["缓存写", r[15] || 0],
          ["输出 (含思考)", r[16] || 0],
        ];
        for (const [pk, pv] of parts) {
          if (pv > 0) {
            m.set(pk, (m.get(pk) || 0) + pv);
            seriesTotals.set(pk, (seriesTotals.get(pk) || 0) + pv);
          }
        }
        continue;
      }

      let sKey = "";
      if (stackBy === "vendor") sKey = vendors[r[2]] || "unknown";
      else if (stackBy === "auth_mode") {
        sKey = r.length > 18 && authModesDict[r[18]] ? authModesDict[r[18]] : inferAuthMode(accounts[r[3]], pgroups[r[9]]);
      } else if (stackBy === "account") sKey = accounts[r[3]] || "unknown";
      else if (stackBy === "model") sKey = models[r[6]] || "unknown";
      else sKey = r[8] === 1 ? "子 Agent" : "主 Agent";

      const val =
        metric === "tokens"
          ? (r[13] || 0) + (r[14] || 0) + (r[15] || 0) + (r[16] || 0)
          : Number(r[17]) || 0;
      m.set(sKey, (m.get(sKey) || 0) + val);
      seriesTotals.set(sKey, (seriesTotals.get(sKey) || 0) + val);
    }

    const timeKeys = Array.from(bucketMap.keys()).sort();
    let sortedSeriesKeys;
    if (metric === "tokens" && stackBy === "toktype") {
      sortedSeriesKeys = TOK_COMPONENT_ORDER.filter((k) => (seriesTotals.get(k) || 0) > 0);
    } else {
      sortedSeriesKeys = Array.from(seriesTotals.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => k);
    }

    let finalSeriesKeys = sortedSeriesKeys;
    let mergedOther = false;
    if (stackBy === "model" && sortedSeriesKeys.length > 8) {
      finalSeriesKeys = sortedSeriesKeys.slice(0, 8);
      mergedOther = true;
    }

    if (stackBy === "model") {
      finalSeriesKeys = [...finalSeriesKeys].sort((a, b) => {
        const va = modelVisualFor(a);
        const vb = modelVisualFor(b);
        if (va.order !== vb.order) return va.order - vb.order;
        return (seriesTotals.get(b) || 0) - (seriesTotals.get(a) || 0);
      });
    }

    const fmtPoint = (v) => (metric === "tokens" ? Math.round(v) : Number(v.toFixed(4)));

    const series = finalSeriesKeys.map((sk) => {
      if (metric === "tokens" && stackBy === "toktype") {
        return {
          key: sk,
          name: sk,
          color: TOK_COMPONENT_COLORS[sk],
          data: timeKeys.map((tk) => fmtPoint(bucketMap.get(tk)?.get(sk) || 0)),
        };
      }
      if (stackBy === "model") {
        const vis = modelVisualFor(sk);
        return {
          key: sk,
          name: sk,
          color: vis.color,
          decal: vis.decal,
          data: timeKeys.map((tk) => fmtPoint(bucketMap.get(tk)?.get(sk) || 0)),
        };
      }
      return {
        key: sk,
        name:
          stackBy === "vendor"
            ? VENDOR_LABELS[sk] || sk
            : stackBy === "auth_mode"
              ? AUTH_MODE_LABELS[sk] || sk
              : sk,
        color:
          stackBy === "auth_mode"
            ? AUTH_MODE_COLORS[sk]
            : sk === "子 Agent"
              ? "#4f46e5"
              : sk === "主 Agent"
                ? "#0284c7"
                : undefined,
        data: timeKeys.map((tk) => fmtPoint(bucketMap.get(tk)?.get(sk) || 0)),
      };
    });

    if (mergedOther) {
      const keep = new Set(finalSeriesKeys);
      series.push({
        key: "__other__",
        name: "其他模型",
        color: "#94a3b8",
        data: timeKeys.map((tk) => {
          let sum = 0;
          for (const [k, v] of bucketMap.get(tk).entries()) {
            if (!keep.has(k)) sum += v;
          }
          return fmtPoint(sum);
        }),
      });
    }

    return {
      labels: timeKeys.map((k) => k.slice(5)),
      series,
      metric,
    };
  }

  renderCostTrendChart(document.getElementById("chart-cost-trend"), buildTrendPayload("cost", state.trendStackBy));
  renderCostTrendChart(document.getElementById("chart-token-trend"), buildTrendPayload("tokens", state.tokenStackBy));

  // Sync active (vendor, account) pairs for strict project/host filtering on quota & calibration sections
  const activePairs = computeActiveVendorAccounts(rows);

  // Chart 2: Quota History
  renderQuotaHistorySection(bounds, activePairs);

  // Quota Latest Cards
  renderQuotaCards(activePairs);

  // Calibration & Attribution Cards
  renderCalibrationCards(activePairs);
}

function renderQuotaHistorySection(bounds, activePairs = null) {
  const seriesMap = state.data?.quotas?.series || {};
  const matchingKeys = getMatchingQuotaSeriesKeys(activePairs);

  // Update scope toggle button active state
  document.querySelectorAll("#quota-window-scope .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.qscope === state.quotaWindowScope);
  });

  renderBucketDropdownOptions(matchingKeys);

  const seriesItems = [];
  for (const k of matchingKeys) {
    if (state.deselectedBuckets.has(k)) continue;
    const [vendor, account, bucketId] = k.split("|");
    const rawPts = seriesMap[k] || [];
    const pts = rawPts.filter((pt) => pt[0] >= bounds.startTs && pt[0] <= bounds.endTs);
    if (pts.length > 0) {
      seriesItems.push({
        key: k,
        label: `${VENDOR_SHORT[vendor] || vendor} · ${account} · ${bucketId}`,
        points: pts,
      });
    }
  }

  renderQuotaHistoryChart(document.getElementById("chart-quota-history"), seriesItems);
}

function renderQuotaCards(activePairs = null) {
  const container = document.getElementById("quota-cards");
  const latest = state.data?.quotas?.latest || [];

  const filtered = latest.filter((q) => matchesQuotaEntity(q.vendor, q.account, activePairs, q.auth_mode || ""));

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state-box">当前筛选条件下暂无实时额度快照（API Key / 网关按量模式无订阅百分比额度）。</div>`;
    return;
  }

  // Group by vendor + account
  const groups = new Map();
  for (const q of filtered) {
    const gk = `${q.vendor}|${q.account}`;
    if (!groups.has(gk)) groups.set(gk, []);
    groups.get(gk).push(q);
  }

  const cardsHtml = [];
  for (const [gk, items] of groups.entries()) {
    const first = items[0];
    const newestTs = Math.max(...items.map((x) => x.ts || 0));
    const provText = PROVENANCE_LABELS[first.provenance] || first.provenance || "未知来源";
    const am = first.auth_mode || inferAuthMode(first.account);
    const amHtml = authModeBadgeHtml(am);
    const planHtml = first.plan_type ? `<span class="pill pill-muted">${escHtml(first.plan_type)}</span>` : "";

    // Sort buckets: 5h first, then weekly, then budget
    const orderRank = (wt) => (wt === "5h" ? 0 : wt === "weekly" ? 1 : 2);
    items.sort((a, b) => orderRank(a.window_type) - orderRank(b.window_type) || String(a.bucket_id).localeCompare(String(b.bucket_id)));

    const rowsHtml = items
      .map((item) => {
        const usedPct = Math.max(0, Math.min(100, Number(item.used_pct) || 0));
        const remPct = item.remaining_pct != null ? Math.max(0, Math.min(100, Number(item.remaining_pct))) : 100 - usedPct;
        const barCls = remPct > 50 ? "progress-ok" : remPct > 20 ? "progress-warn" : "progress-danger";
        const cd = fmtCountdown(item.reset_ts, item.provenance, item.vendor);
        const usdStr =
          item.used_usd != null && item.limit_usd != null
            ? `<span class="mono-text">${fmtUsd(item.used_usd)} / ${fmtUsd(item.limit_usd)}</span>`
            : "";
        const rateStr =
          item.rate_per_hour != null && item.rate_per_hour > 0
            ? `<span class="pill pill-accent" title="${item.eta_ts ? `预计耗尽: ${escHtml(fmtShanghaiShort(item.eta_ts))}` : "当前燃烧速率"}">${Number(item.rate_per_hour).toFixed(1)}%/h</span>`
            : "";
        const staleTag =
          item.stale && !cd.stale
            ? `<span class="pill pill-muted">快照较旧</span>`
            : "";

        return `
          <div class="quota-bucket-row">
            <div class="quota-bucket-top">
              <span class="quota-bucket-name">${escHtml(item.bucket_id)} ${item.pool ? `<span class="muted-text">(${escHtml(item.pool)})</span>` : ""} ${rateStr}</span>
              <span class="quota-pct">${usdStr ? `${usdStr} · ` : ""}剩余 ${fmtPct(remPct)} <span class="muted-text">(已用 ${fmtPct(usedPct)})</span></span>
            </div>
            <div class="progress-track">
              <div class="progress-fill ${barCls}" style="width: ${usedPct.toFixed(1)}%"></div>
            </div>
            <div class="quota-bucket-foot">
              <span class="${cd.stale ? "pill pill-warn" : ""}">${escHtml(cd.text)}</span>
              <span class="mono-text">${staleTag} 快照 ${fmtRelativeAge(item.ts)}</span>
            </div>
          </div>
        `;
      })
      .join("");

    cardsHtml.push(`
      <article class="quota-card" data-group="${escHtml(gk)}">
        <div class="quota-card-head">
          <div class="quota-card-id">
            ${vendorBadgeHtml(first.vendor)}
            <span class="quota-account">${escHtml(first.account)}</span>
            ${amHtml}
            ${planHtml}
          </div>
          <div class="quota-card-meta">
            <span class="pill pill-muted">${escHtml(provText)}</span>
            <span class="muted-text mono-text" title="${escHtml(fmtShanghaiDateTime(newestTs, true))}">${fmtShanghaiShort(newestTs)}</span>
          </div>
        </div>
        ${rowsHtml}
      </article>
    `);
  }

  container.innerHTML = cardsHtml.join("");
}

function fmtCiPct(ci) {
  if (ci == null) return "";
  if (Array.isArray(ci) && ci.length >= 2) {
    return ` [${fmtPct(ci[0])} ~ ${fmtPct(ci[1])}]`;
  }
  if (typeof ci === "number" && !Number.isNaN(ci)) {
    return ` (±${fmtPct(ci)})`;
  }
  return "";
}

function isWeeklyTotalCalibration(c) {
  const wt = String(c.window_type || "").toLowerCase();
  const pool = String(c.pool || "").toLowerCase();
  const bid = String(c.bucket_id || "").toLowerCase();
  if (wt !== "weekly" && wt !== "budget_weekly_usd") return false;
  if (pool === "3p" || pool === "fable") return false;
  if (bid.includes("3p") || bid.includes("fable") || bid.includes("5h")) return false;
  return true;
}

function renderCalibrationCards(activePairs = null) {
  const container = document.getElementById("calibration-cards");
  const cals = state.data?.calibrations || [];
  const winKey = state.calWindow; // 7d | all

  const filtered = cals.filter((c) => isWeeklyTotalCalibration(c) && matchesQuotaEntity(c.vendor, c.account, activePairs, c.auth_mode || ""));

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state-box">当前筛选条件下暂无额度标定与归因数据。</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((c) => {
      const st = CAL_STATUS_MAP[c.status] || { text: c.status || "未知", cls: "pill-muted" };
      const amHtml = authModeBadgeHtml(c.auth_mode || inferAuthMode(c.account));
      const weightBadge = quotaWeightsBadgeHtml(c.quota_weights);
      const shiftBadge = c.regime_shift
        ? `<span class="pill pill-danger" title="检测到费率/系数变点 (${escHtml(fmtShanghaiDateTime(c.change_point_ts))})">变点切换</span>`
        : "";

      // Exact budget gateway subtraction card
      if (c.exact_budget) {
        const eb = c.exact_budget;
        const ew = eb.windows?.[winKey] || eb.windows?.["all"] || eb;
        const usedUsd = ew.total_usd ?? eb.current_used_usd ?? eb.used_usd;
        const curUsedUsd = eb.current_used_usd;
        const limitUsd = eb.limit_usd;
        const localUsd = ew.local_usd ?? eb.local_usd;
        const remoteUsd = ew.remote_usd ?? eb.remote_usd;
        const pureRemoteUsd = ew.pure_remote_usd;
        const remotePct = ew.remote_pct ?? (usedUsd > 0 && remoteUsd != null ? (remoteUsd / usedUsd) * 100 : null);
        return `
          <article class="cal-card">
            <div class="cal-head">
              <div class="quota-card-id">
                ${vendorBadgeHtml(c.vendor)}
                <span class="quota-account">${escHtml(c.account)}</span>
                ${amHtml}
                <span class="pill pill-muted">${escHtml(c.bucket_id)}</span>
              </div>
              <div class="quota-card-meta">
                <span class="pill pill-ok">网关精确减法</span>
                ${shiftBadge}
              </div>
            </div>
            <div class="cal-headline">
              <span class="muted-text">网关周预算 (${winKey === "7d" ? "近 7 天累计" : "全历史累计"}${curUsedUsd != null ? ` · 最新快照 ${fmtUsd(curUsedUsd)}` : ""})</span>
              <strong class="mono-text">${fmtUsd(usedUsd)}${limitUsd != null ? ` / 周上限 ${fmtUsd(limitUsd)}` : ""}</strong>
            </div>
            <div class="cal-metrics-grid">
              <div class="cal-group-box">
                <div class="cal-group-title measured">实测值 · 本机</div>
                <div class="cal-kv"><span class="cal-kv-k">本机实测费用</span><span class="cal-kv-v">${fmtUsd(localUsd)}</span></div>
                <div class="cal-kv"><span class="cal-kv-k">本机占比</span><span class="cal-kv-v">${usedUsd > 0 && localUsd != null ? fmtPct((localUsd / usedUsd) * 100) : "—"}</span></div>
              </div>
              <div class="cal-group-box">
                <div class="cal-group-title measured">实测值 · 外机精确减法</div>
                <div class="cal-kv"><span class="cal-kv-k">外机费用 (总−本机)</span><span class="cal-kv-v">${fmtUsd(remoteUsd)}</span></div>
                <div class="cal-kv"><span class="cal-kv-k">外机占比</span><span class="cal-kv-v">${fmtPct(remotePct)}</span></div>
                ${pureRemoteUsd != null ? `<div class="cal-kv"><span class="cal-kv-k">纯外机静默实测</span><span class="cal-kv-v">${fmtUsd(pureRemoteUsd)}</span></div>` : ""}
              </div>
            </div>
          </article>
        `;
      }

      const w = c.windows?.[winKey] || c.windows?.["7d"] || c.windows?.["all"] || {};
      const hasRate = c.usd_per_100 != null;
      const rateText = hasRate
        ? `${fmtUsd(c.usd_per_100)} (95% CI: ${fmtUsd(c.usd_per_100_lo)} ~ ${fmtUsd(c.usd_per_100_hi)})`
        : c.preview_usd_per_100 != null
          ? `预览约 ${fmtUsd(c.preview_usd_per_100)}（清洁样本积累中）`
          : "待标定（清洁样本不足）";

      return `
        <article class="cal-card">
          <div class="cal-head">
            <div class="quota-card-id">
              ${vendorBadgeHtml(c.vendor)}
              <span class="quota-account">${escHtml(c.account)}</span>
              ${amHtml}
              <span class="pill pill-muted">${escHtml(c.bucket_id)}</span>
              ${weightBadge}
            </div>
            <div class="quota-card-meta">
              <span class="pill ${st.cls}">${escHtml(st.text)}</span>
              ${shiftBadge}
            </div>
          </div>

          <div class="cal-headline">
            <span class="muted-text">标定 100% 额度 ≈</span>
            <strong class="mono-text" style="font-size:14px;">${rateText}</strong>
          </div>

          <div class="cal-metrics-grid">
            <div class="cal-group-box">
              <div class="cal-group-title measured">实测值 (${winKey === "7d" ? "近 7 天" : "全历史"})</div>
              <div class="cal-kv"><span class="cal-kv-k">总推进额度</span><span class="cal-kv-v">${fmtPct(w.total_pct)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">本机实测费用</span><span class="cal-kv-v">${fmtUsd(w.local_cost_usd ?? w.est_local_usd)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">纯外机实测占比</span><span class="cal-kv-v">${fmtPct(w.pure_remote_pct)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">清洁块 / 总块</span><span class="cal-kv-v">${fmtInt(c.clean_blocks)} / ${fmtInt(c.total_blocks)} (n_eff=${c.n_eff != null ? Number(c.n_eff).toFixed(1) : "—"})</span></div>
            </div>
            <div class="cal-group-box">
              <div class="cal-group-title estimated">统计估算值 (${winKey === "7d" ? "近 7 天" : "全历史"})</div>
              <div class="cal-kv"><span class="cal-kv-k">全量等效 USD</span><span class="cal-kv-v">${fmtUsd(w.est_total_usd)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">外机等效估算 USD</span><span class="cal-kv-v">${fmtUsd(w.est_remote_usd)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">本机归因额度</span><span class="cal-kv-v">${fmtPct(w.local_pct)}${fmtCiPct(w.local_ci)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">外机总归因额度</span><span class="cal-kv-v">${fmtPct(w.remote_pct)}${fmtCiPct(w.remote_ci)}</span></div>
              <div class="cal-kv"><span class="cal-kv-k">未标定 / 混杂占比</span><span class="cal-kv-v">${fmtPct(w.uncalibrated_pct)}</span></div>
            </div>
          </div>
        </article>
      `;
    })
    .join("");
}

// ==================== TAB 2: MODEL LEDGER ====================

function renderModelLedger(rows) {
  const data = state.data;
  const dicts = data.dicts || {};
  const modelsDict = dicts.models || [];
  const vendorsDict = dicts.vendors || [];
  const effortsDict = dicts.efforts || [];
  const pgroupsDict = dicts.provider_groups || [];
  const pstatusesDict = dicts.price_statuses || [];
  const pModels = data.pricing?.models || {};

  const map = new Map();

  for (const r of rows) {
    const family = modelsDict[r[6]] || "unknown";
    const vendor = vendorsDict[r[2]] || "";
    const effort = effortsDict[r[7]] || "默认";
    const isSub = r[8] === 1;
    const pgroup = pgroupsDict[r[9]] || "official";
    const pstatus = pstatusesDict[r[10]] || "official";
    const req = r[11] || 0;
    const sess = r[12] || 0;
    const inp = r[13] || 0;
    const cr = r[14] || 0;
    const cw = r[15] || 0;
    const out = r[16] || 0;
    const cost = Number(r[17]) || 0;

    if (!map.has(family)) {
      const pm = lookupPriceSpec(family, pModels) || {};
      map.set(family, {
        family,
        vendors: new Set(),
        pgroups: new Set(),
        statuses: new Set(),
        isHeavy: isHeavyModel(family),
        inpPrice: pm.inp ?? null,
        crPrice: pm.cr ?? null,
        cw5mPrice: pm.cw5m ?? null,
        cw1hPrice: pm.cw1h ?? null,
        outPrice: pm.out ?? null,
        req: 0,
        sess: 0,
        inp: 0,
        cr: 0,
        cw: 0,
        out: 0,
        cost: 0,
        subCost: 0,
        mainCost: 0,
        effortReqs: new Map(),
        breakdown: new Map(), // `${effort}|${isSub ? 1 : 0}` -> stats
      });
    }

    const entry = map.get(family);
    entry.vendors.add(vendor);
    entry.pgroups.add(pgroup);
    entry.statuses.add(pstatus);
    entry.req += req;
    entry.sess += sess;
    entry.inp += inp;
    entry.cr += cr;
    entry.cw += cw;
    entry.out += out;
    entry.cost += cost;
    if (isSub) entry.subCost += cost;
    else entry.mainCost += cost;

    const effLabel = effort || "默认";
    entry.effortReqs.set(effLabel, (entry.effortReqs.get(effLabel) || 0) + req);

    const bKey = `${effLabel}|${isSub ? 1 : 0}`;
    if (!entry.breakdown.has(bKey)) {
      entry.breakdown.set(bKey, { effort: effLabel, isSub, req: 0, sess: 0, inp: 0, cr: 0, cw: 0, out: 0, cost: 0 });
    }
    const b = entry.breakdown.get(bKey);
    b.req += req;
    b.sess += sess;
    b.inp += inp;
    b.cr += cr;
    b.cw += cw;
    b.out += out;
    b.cost += cost;
  }

  const q = state.modelSearch.trim().toLowerCase();
  let items = Array.from(map.values()).filter((it) => !q || it.family.toLowerCase().includes(q));

  for (const it of items) {
    it.subPct = it.cost > 0 ? (it.subCost / it.cost) * 100 : 0;
    it.status = it.statuses.has("unpriced") ? "unpriced" : it.statuses.has("estimated") ? "estimated" : "official";
  }

  // Sorting
  const { key, dir } = state.sort.models;
  const mul = dir === "asc" ? 1 : -1;
  items.sort((a, b) => {
    const va = a[key] ?? -1;
    const vb = b[key] ?? -1;
    if (typeof va === "string") return va.localeCompare(String(vb)) * mul;
    return (Number(va) - Number(vb)) * mul;
  });

  updateSortIndicators("model-ledger-table", key, dir);
  document.getElementById("model-count-label").textContent = `${items.length} 个模型族`;

  const tbody = document.getElementById("model-ledger-tbody");
  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="13" class="empty-cell">当前筛选条件下暂无模型账本记录</td></tr>`;
    return;
  }

  const htmlRows = [];
  for (const it of items) {
    const expanded = state.expandedModels.has(it.family);
    const vBadges = Array.from(it.vendors).map(vendorBadgeHtml).join(" ");
    const hasCustom = Array.from(it.pgroups).some(isCustomProvider);
    const firstVendor = Array.from(it.vendors)[0] || "";
    const vis = modelVisualFor(it.family, firstVendor);
    const tierBadge = `<span class="pill ${escHtml(vis.cls)}">${escHtml(vis.shortLabel)}</span>`;
    const customBadge = hasCustom
      ? `<span class="pill pill-custom">${escHtml(Array.from(it.pgroups).filter(isCustomProvider).join(","))}</span>`
      : "";

    const priceCell =
      it.inpPrice != null
        ? `${it.inpPrice} / ${it.crPrice ?? "—"} / ${it.outPrice ?? "—"}`
        : "—";

    const effortTags = Array.from(it.effortReqs.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([eff, cnt]) => {
        const pct = it.req > 0 ? Math.round((cnt / it.req) * 100) : 0;
        return `<span class="effort-tag">${escHtml(eff)} ${pct}%</span>`;
      })
      .join("");

    const st = PRICE_STATUS_MAP[it.status] || { text: it.status, cls: "pill-muted" };
    const subWidth = it.cost > 0 ? Math.min(100, Math.max(0, it.subPct)) : 0;

    htmlRows.push(`
      <tr class="row-main row-clickable" data-model-row="${escHtml(it.family)}">
        <td class="col-expand"><button type="button" class="expand-btn" aria-label="展开明细">${expanded ? "−" : "+"}</button></td>
        <td>
          <div style="display:flex;align-items:center;gap:7px;">
            ${modelSwatchHtml(vis)}
            <strong class="mono-text">${escHtml(it.family)}</strong>
            ${tierBadge} ${vBadges} ${customBadge}
          </div>
        </td>
        <td class="num mono-text" title="5m缓写: ${it.cw5mPrice ?? "—"} / 1h缓写: ${it.cw1hPrice ?? "—"}">${priceCell}</td>
        <td><div class="effort-tags">${effortTags}</div></td>
        <td class="num">${fmtInt(it.req)}</td>
        <td class="num">${fmtInt(it.sess)}</td>
        <td class="num">
          <div class="ratio-wrap" title="主 ${fmtUsd(it.mainCost)} / 子 ${fmtUsd(it.subCost)}">
            <div class="ratio-bar"><div class="ratio-sub" style="width:${subWidth.toFixed(1)}%"></div></div>
            <span class="ratio-text">子 ${fmtPct(it.subPct)}</span>
          </div>
        </td>
        <td class="num">${fmtTokens(it.inp)}</td>
        <td class="num">${fmtTokens(it.cr)}</td>
        <td class="num">${fmtTokens(it.cw)}</td>
        <td class="num">${fmtTokens(it.out)}</td>
        <td class="num"><strong>${it.status === "unpriced" && it.cost === 0 ? "—" : fmtUsd(it.cost)}</strong></td>
        <td><span class="pill ${st.cls}">${escHtml(st.text)}</span></td>
      </tr>
    `);

    if (expanded) {
      const subItems = Array.from(it.breakdown.values()).sort((a, b) => b.cost - a.cost || b.req - a.req);
      const subHtml = subItems
        .map((b) => {
          const share = it.cost > 0 ? (b.cost / it.cost) * 100 : 0;
          return `
            <tr>
              <td><span class="pill ${b.isSub ? "pill-accent" : "pill-muted"}">${b.isSub ? "子 Agent" : "主 Agent"}</span></td>
              <td class="mono-text">${escHtml(b.effort)}</td>
              <td class="num">${fmtInt(b.req)}</td>
              <td class="num">${fmtTokens(b.inp)}</td>
              <td class="num">${fmtTokens(b.cr)}</td>
              <td class="num">${fmtTokens(b.cw)}</td>
              <td class="num">${fmtTokens(b.out)}</td>
              <td class="num">${fmtUsd(b.cost)}</td>
              <td class="num">${fmtPct(share)}</td>
            </tr>
          `;
        })
        .join("");

      htmlRows.push(`
        <tr class="expand-row">
          <td colspan="13">
            <table class="sub-table">
              <thead>
                <tr>
                  <th>Agent 类型</th>
                  <th>思考强度</th>
                  <th class="num">调用数</th>
                  <th class="num">未缓存输入</th>
                  <th class="num">缓存读</th>
                  <th class="num">缓存写</th>
                  <th class="num">输出 Token</th>
                  <th class="num">等效费用</th>
                  <th class="num">占该模型比重</th>
                </tr>
              </thead>
              <tbody>${subHtml}</tbody>
            </table>
          </td>
        </tr>
      `);
    }
  }

  tbody.innerHTML = htmlRows.join("");
}

// ==================== TAB 3: SUBAGENT ANALYSIS ====================

function computeDowngradeSavings(row, vendor, targetFamily, pModels) {
  if (!targetFamily) return 0;
  const tp = pModels[targetFamily];
  if (!tp || tp.inp == null) return 0;
  const cost = Number(row[17]) || 0;
  if (cost <= 0) return 0;

  const inp = row[13] || 0;
  const cr = row[14] || 0;
  const cw = row[15] || 0;
  const out = row[16] || 0;

  const targetCost =
    (inp * (tp.inp || 0) +
      cr * (tp.cr || 0) +
      cw * (tp.cw5m ?? tp.inp ?? 0) +
      out * (tp.out || 0)) /
    1e6;

  return Math.max(0, cost - targetCost);
}

function renderSubagentView(rows) {
  const data = state.data;
  const dicts = data.dicts || {};
  const vendorsDict = dicts.vendors || [];
  const modelsDict = dicts.models || [];
  const pModels = data.pricing?.models || {};
  const downgradeTargets = data.pricing?.downgrade_targets || {};

  // Warning if global filter is set to "仅主 Agent"
  const warnEl = document.getElementById("subagent-mode-warning");
  if (state.filters.subagentMode === "main") {
    warnEl.classList.remove("hidden");
    warnEl.innerHTML = `
      <span>当前顶部筛选已设置为「仅主 Agent」，因此子 Agent 指标与图表为 0。</span>
      <button type="button" class="btn-mini" id="btn-switch-sub-all">切回「全部（合并主子）」</button>
    `;
    document.getElementById("btn-switch-sub-all")?.addEventListener("click", () => {
      state.filters.subagentMode = "all";
      renderFilterControls();
      renderAll();
    });
  } else {
    warnEl.classList.add("hidden");
    warnEl.innerHTML = "";
  }

  let mainCost = 0;
  let subCost = 0;
  let subReqs = 0;
  let subHeavyReqs = 0;
  let subHeavyCost = 0;
  let totalSavings = 0;

  const byVendor = new Map();
  const byModelAll = new Map();
  const subModelMap = new Map();

  for (const r of rows) {
    const vendor = vendorsDict[r[2]] || "unknown";
    const family = modelsDict[r[6]] || "unknown";
    const isSub = r[8] === 1;
    const req = r[11] || 0;
    const tok = (r[13] || 0) + (r[14] || 0) + (r[15] || 0) + (r[16] || 0);
    const cost = Number(r[17]) || 0;
    const heavy = isHeavyModel(family);

    if (!byVendor.has(vendor)) byVendor.set(vendor, { label: VENDOR_LABELS[vendor] || vendor, mainCost: 0, subCost: 0 });
    if (!byModelAll.has(family)) byModelAll.set(family, { label: family, mainCost: 0, subCost: 0 });

    if (isSub) {
      subCost += cost;
      subReqs += req;
      byVendor.get(vendor).subCost += cost;
      byModelAll.get(family).subCost += cost;

      if (heavy) {
        subHeavyReqs += req;
        subHeavyCost += cost;
      }

      const targetFamily = heavy ? downgradeTargets[vendor] || null : null;
      const savings = targetFamily ? computeDowngradeSavings(r, vendor, targetFamily, pModels) : 0;
      totalSavings += savings;

      const key = `${vendor}|${family}`;
      if (!subModelMap.has(key)) {
        subModelMap.set(key, {
          family,
          vendor,
          isHeavy: heavy,
          heavy: heavy ? 1 : 0,
          req: 0,
          tok: 0,
          cost: 0,
          targetFamily: targetFamily || "—",
          savings: 0,
        });
      }
      const sm = subModelMap.get(key);
      sm.req += req;
      sm.tok += tok;
      sm.cost += cost;
      sm.savings += savings;
    } else {
      mainCost += cost;
      byVendor.get(vendor).mainCost += cost;
      byModelAll.get(family).mainCost += cost;
    }
  }

  const totalCost = mainCost + subCost;
  const subShare = totalCost > 0 ? (subCost / totalCost) * 100 : null;
  const subAvgCost = subReqs > 0 ? subCost / subReqs : null;
  const heavyReqPct = subReqs > 0 ? (subHeavyReqs / subReqs) * 100 : null;
  const heavyCostPct = subCost > 0 ? (subHeavyCost / subCost) * 100 : null;

  document.getElementById("subagent-kpis").innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label"><span>主 vs 子 Agent 费用占比</span></div>
      <div class="kpi-value">${subShare == null ? "—" : fmtPct(subShare)}</div>
      <div class="kpi-sub">子 ${fmtUsd(subCost)} vs 主 ${fmtUsd(mainCost)}（总 ${fmtUsd(totalCost)}）</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>子 Agent 单次调用均价</span></div>
      <div class="kpi-value">${fmtUsd(subAvgCost)}</div>
      <div class="kpi-sub">共 ${fmtInt(subReqs)} 次子 Agent 调用</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>子 Agent 重模型调用占比</span><span class="pill pill-danger">高配低用指标</span></div>
      <div class="kpi-value">${heavyReqPct == null ? "—" : fmtPct(heavyReqPct)}</div>
      <div class="kpi-sub">重模型 ${fmtInt(subHeavyReqs)} 次 · 占子费用 ${heavyCostPct == null ? "—" : fmtPct(heavyCostPct)}</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label"><span>重模型降级预计可省</span><span class="pill pill-ok">按实际 Token 重算</span></div>
      <div class="kpi-value">${fmtUsd(totalSavings)}</div>
      <div class="kpi-sub">将重模型子调用切换至各厂商推荐轻模型</div>
    </div>
  `;

  // Compare chart
  const compareRows =
    state.subCompareDim === "vendor"
      ? Array.from(byVendor.values()).sort((a, b) => b.mainCost + b.subCost - (a.mainCost + a.subCost))
      : Array.from(byModelAll.values())
          .sort((a, b) => b.mainCost + b.subCost - (a.mainCost + a.subCost))
          .slice(0, 10);
  renderSubagentCompareChart(document.getElementById("chart-subagent-compare"), compareRows);

  // Subagent model table + Pie/Avg charts
  const subModels = Array.from(subModelMap.values()).map((m) => ({
    ...m,
    avgCost: m.req > 0 ? m.cost / m.req : 0,
  }));

  // Aggregate by family for pie & avg charts (in case same family appears across vendors)
  const pieAgg = new Map();
  for (const m of subModels) {
    if (!pieAgg.has(m.family)) {
      const vis = modelVisualFor(m.family, m.vendor);
      pieAgg.set(m.family, {
        family: m.family,
        req: 0,
        cost: 0,
        isHeavy: m.isHeavy,
        color: vis.color,
        decal: vis.decal,
        tierLabel: vis.label,
        order: vis.order,
      });
    }
    const p = pieAgg.get(m.family);
    p.req += m.req;
    p.cost += m.cost;
  }
  const pieList = Array.from(pieAgg.values()).map((p) => ({
    ...p,
    avgCost: p.req > 0 ? p.cost / p.req : 0,
  }));

  renderSubagentPieChart(document.getElementById("chart-subagent-pie"), pieList);
  renderSubagentAvgChart(document.getElementById("chart-subagent-avg"), pieList);

  const { key, dir } = state.sort.subagents;
  const mul = dir === "asc" ? 1 : -1;
  subModels.sort((a, b) => {
    const va = a[key] ?? 0;
    const vb = b[key] ?? 0;
    if (typeof va === "string") return va.localeCompare(String(vb)) * mul;
    return (Number(va) - Number(vb)) * mul;
  });

  updateSortIndicators("subagent-table", key, dir);

  const tbody = document.getElementById("subagent-tbody");
  if (subModels.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="empty-cell">当前筛选条件下暂无子 Agent 调用记录</td></tr>`;
    return;
  }

  tbody.innerHTML = subModels
    .map((m) => {
      const vis = modelVisualFor(m.family, m.vendor);
      return `
    <tr class="row-main">
      <td>
        <div style="display:flex;align-items:center;gap:7px;">
          ${modelSwatchHtml(vis)}
          <strong class="mono-text">${escHtml(m.family)}</strong>
        </div>
      </td>
      <td>${vendorBadgeHtml(m.vendor)}</td>
      <td><span class="pill ${escHtml(vis.cls)}">${escHtml(vis.label)}</span></td>
      <td class="num">${fmtInt(m.req)}</td>
      <td class="num">${fmtTokens(m.tok)}</td>
      <td class="num"><strong>${fmtUsd(m.cost)}</strong></td>
      <td class="num">${fmtUsd(m.avgCost)}</td>
      <td class="mono-text">${m.targetFamily !== "—" ? `→ ${escHtml(m.targetFamily)}` : "—"}</td>
      <td class="num">${m.savings > 0 ? `<span style="color:var(--ok);font-weight:600;">${fmtUsd(m.savings)}</span>` : "—"}</td>
    </tr>
  `;
    })
    .join("");
}

// ==================== TAB 4: PROJECTS & SESSIONS ====================

function renderProjectsAndSessionsView(rows) {
  const data = state.data;
  const dicts = data.dicts || {};
  const projectsDict = dicts.projects || [];
  const hostsDict = dicts.hosts || [];
  const vendorsDict = dicts.vendors || [];

  // Aggregate projects from filtered cube rows
  const projMap = new Map();
  for (const r of rows) {
    const project = projectsDict[r[5]] || "unknown";
    const host = hostsDict[r[4]] || "";
    const vendor = vendorsDict[r[2]] || "";
    const isSub = r[8] === 1;
    const req = r[11] || 0;
    const sess = r[12] || 0;
    const tok = (r[13] || 0) + (r[14] || 0) + (r[15] || 0) + (r[16] || 0);
    const cost = Number(r[17]) || 0;

    if (!projMap.has(project)) {
      projMap.set(project, {
        project,
        hosts: new Set(),
        vendors: new Set(),
        req: 0,
        sess: 0,
        tok: 0,
        cost: 0,
        subCost: 0,
        mainCost: 0,
      });
    }
    const p = projMap.get(project);
    if (host) p.hosts.add(host);
    if (vendor) p.vendors.add(vendor);
    p.req += req;
    p.sess += sess;
    p.tok += tok;
    p.cost += cost;
    if (isSub) p.subCost += cost;
    else p.mainCost += cost;
  }

  const projList = Array.from(projMap.values()).map((p) => ({
    ...p,
    subPct: p.cost > 0 ? (p.subCost / p.cost) * 100 : 0,
  }));

  const pSort = state.sort.projects;
  const pMul = pSort.dir === "asc" ? 1 : -1;
  projList.sort((a, b) => {
    const va = a[pSort.key] ?? 0;
    const vb = b[pSort.key] ?? 0;
    if (typeof va === "string") return va.localeCompare(String(vb)) * pMul;
    return (Number(va) - Number(vb)) * pMul;
  });

  updateSortIndicators("project-table", pSort.key, pSort.dir);

  const projTbody = document.getElementById("project-tbody");
  if (projList.length === 0) {
    projTbody.innerHTML = `<tr><td colspan="8" class="empty-cell">当前筛选条件下暂无项目消耗记录</td></tr>`;
  } else {
    projTbody.innerHTML = projList
      .map((p) => {
        const inFilter = state.filters.projects.has(p.project);
        const subW = p.cost > 0 ? Math.min(100, Math.max(0, p.subPct)) : 0;
        return `
          <tr class="row-main">
            <td>
              <button type="button" class="project-link-btn ${inFilter ? "in-filter" : ""}" data-toggle-project="${escHtml(p.project)}" title="${inFilter ? "点击从顶部筛选移除" : "点击加入顶部项目筛选"}">
                ${escHtml(p.project)} ${inFilter ? "✓" : ""}
              </button>
            </td>
            <td class="mono-text">${Array.from(p.hosts).map(escHtml).join(", ")}</td>
            <td>${Array.from(p.vendors).map(vendorBadgeHtml).join(" ")}</td>
            <td class="num">${fmtInt(p.req)}</td>
            <td class="num">${fmtInt(p.sess)}</td>
            <td class="num">
              <div class="ratio-wrap" title="主 ${fmtUsd(p.mainCost)} / 子 ${fmtUsd(p.subCost)}">
                <div class="ratio-bar"><div class="ratio-sub" style="width:${subW.toFixed(1)}%"></div></div>
                <span class="ratio-text">子 ${fmtPct(p.subPct)}</span>
              </div>
            </td>
            <td class="num">${fmtTokens(p.tok)}</td>
            <td class="num"><strong>${fmtUsd(p.cost)}</strong></td>
          </tr>
        `;
      })
      .join("");
  }

  // Sessions table
  const sessions = filterSessions();
  const sSort = state.sort.sessions;
  const sMul = sSort.dir === "asc" ? 1 : -1;
  sessions.sort((a, b) => {
    const va = a[sSort.key] ?? 0;
    const vb = b[sSort.key] ?? 0;
    if (typeof va === "string") return va.localeCompare(String(vb)) * sMul;
    return (Number(va) - Number(vb)) * sMul;
  });

  updateSortIndicators("session-table", sSort.key, sSort.dir);
  document.getElementById("session-count-label").textContent = `${sessions.length} 条会话`;

  const sessTbody = document.getElementById("session-tbody");
  if (sessions.length === 0) {
    sessTbody.innerHTML = `<tr><td colspan="9" class="empty-cell">当前筛选条件下暂无匹配的 Top 高消耗会话</td></tr>`;
    return;
  }

  const sessHtml = [];
  for (const s of sessions) {
    const expanded = state.expandedSessions.has(s.sid);
    const subCostPct = s.cost_total > 0 ? ((s.cost_sub || 0) / s.cost_total) * 100 : 0;

    sessHtml.push(`
      <tr class="row-main row-clickable" data-session-row="${escHtml(s.sid)}">
        <td class="col-expand"><button type="button" class="expand-btn" aria-label="展开会话明细">${expanded ? "−" : "+"}</button></td>
        <td class="mono-text"><strong>${escHtml(s.sid)}</strong></td>
        <td class="mono-text">${fmtShanghaiShort(s.ts_start)} ~ ${fmtShanghaiShort(s.ts_end)}</td>
        <td>${escHtml(s.project || "—")}</td>
        <td>${vendorBadgeHtml(s.vendor)} ${authModeBadgeHtml(s.auth_mode || inferAuthMode(s.account))} <span class="mono-text muted-text">${escHtml(s.account || "")}</span></td>
        <td class="mono-text">${escHtml(s.host || "—")}</td>
        <td class="num">${fmtInt(s.req_total)} <span class="muted-text">/ 子 ${fmtInt(s.req_sub)}</span></td>
        <td class="num">${fmtTokens(s.tok_total)}</td>
        <td class="num"><strong>${fmtUsd(s.cost_total)}</strong> <span class="muted-text">(${fmtPct(subCostPct)})</span></td>
      </tr>
    `);

    if (expanded) {
      const subMode = state.filters.subagentMode;
      const mRows = [...(s.models || [])]
        .filter((m) => (subMode === "main" ? !m.is_subagent : subMode === "sub" ? Boolean(m.is_subagent) : true))
        .sort((a, b) => (b.cost || 0) - (a.cost || 0) || (b.req || 0) - (a.req || 0));
      const detailHtml =
        mRows.length === 0
          ? `<tr><td colspan="5" class="muted-text">无模型构成明细</td></tr>`
          : mRows
              .map((m) => {
                const share = s.cost_total > 0 ? ((m.cost || 0) / s.cost_total) * 100 : 0;
                const vis = modelVisualFor(m.model, s.vendor);
                return `
                  <tr>
                    <td><span class="pill ${m.is_subagent ? "pill-accent" : "pill-muted"}">${m.is_subagent ? "子 Agent" : "主 Agent"}</span></td>
                    <td class="mono-text"><span style="display:inline-flex;align-items:center;gap:6px;">${modelSwatchHtml(vis)}${escHtml(m.model)}</span></td>
                    <td class="num">${fmtInt(m.req)}</td>
                    <td class="num">${fmtTokens(m.tok)}</td>
                    <td class="num">${fmtUsd(m.cost)} <span class="muted-text">(${fmtPct(share)})</span></td>
                  </tr>
                `;
              })
              .join("");

      sessHtml.push(`
        <tr class="expand-row">
          <td colspan="9">
            <table class="sub-table">
              <thead>
                <tr>
                  <th>Agent 类型</th>
                  <th>模型族</th>
                  <th class="num">调用数</th>
                  <th class="num">Token 总量</th>
                  <th class="num">等效费用 (占比)</th>
                </tr>
              </thead>
              <tbody>${detailHtml}</tbody>
            </table>
          </td>
        </tr>
      `);
    }
  }

  sessTbody.innerHTML = sessHtml.join("");
}

function updateSortIndicators(tableId, activeKey, dir) {
  const table = document.getElementById(tableId);
  if (!table) return;
  table.querySelectorAll("th.sortable").forEach((th) => {
    const k = th.dataset.sort;
    const ind = th.querySelector(".sort-ind");
    if (k === activeKey) {
      th.classList.add("sort-active");
      if (ind) ind.textContent = dir === "asc" ? "▲" : "▼";
    } else {
      th.classList.remove("sort-active");
      if (ind) ind.textContent = "";
    }
  });
}

// ==================== Event Wiring ====================

function resetFilters() {
  const hosts = state.data?.dicts?.hosts || [];
  const defHost = state.data?.default_host || "wsl";
  state.filters.timePreset = "7d";
  state.filters.customStart = "";
  state.filters.customEnd = "";
  state.filters.vendors.clear();
  state.filters.authModes.clear();
  state.filters.accounts.clear();
  state.filters.projects.clear();
  state.filters.subagentMode = "all";
  state.filters.hosts = hosts.includes(defHost) ? new Set([defHost]) : new Set(hosts);
  state.quotaWindowScope = "total";
  state.deselectedBuckets.clear();
  syncDateInputsFromPreset();
  renderFilterControls();
  renderAll();
}

function setupSortHandlers(tableId, sortDomain) {
  const table = document.getElementById(tableId);
  table?.querySelector("thead")?.addEventListener("click", (e) => {
    const th = e.target.closest("th.sortable");
    if (!th) return;
    const key = th.dataset.sort;
    const s = state.sort[sortDomain];
    if (s.key === key) {
      s.dir = s.dir === "desc" ? "asc" : "desc";
    } else {
      s.key = key;
      s.dir = key === "family" || key === "project" || key === "vendor" || key === "status" ? "asc" : "desc";
    }
    renderAll();
  });
}

function initEvents() {
  // Manual refresh
  document.getElementById("btn-refresh").addEventListener("click", () => loadData(true));

  // Tab switching
  document.querySelector(".tab-bar").addEventListener("click", (e) => {
    const btn = e.target.closest(".tab-btn");
    if (!btn) return;
    const tab = btn.dataset.tab;
    state.activeTab = tab;
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    document.querySelectorAll(".view-panel").forEach((p) => p.classList.toggle("active", p.dataset.tabPanel === tab));
    renderActiveTab();
    requestAnimationFrame(() => resizeAllCharts());
  });

  // Time presets
  document.getElementById("time-presets").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.filters.timePreset = btn.dataset.preset;
    syncDateInputsFromPreset();
    renderFilterControls();
    renderAll();
  });

  // Custom dates
  const onDateChange = () => {
    const s = document.getElementById("date-start").value;
    const en = document.getElementById("date-end").value;
    state.filters.timePreset = "custom";
    state.filters.customStart = s;
    state.filters.customEnd = en;
    renderFilterControls();
    renderAll();
  };
  document.getElementById("date-start").addEventListener("change", onDateChange);
  document.getElementById("date-end").addEventListener("change", onDateChange);

  // Subagent mode
  document.getElementById("subagent-mode").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.filters.subagentMode = btn.dataset.mode;
    renderFilterControls();
    renderAll();
  });

  // Reset filters
  document.getElementById("btn-reset-filters").addEventListener("click", resetFilters);

  // Vendor chips
  document.getElementById("vendor-chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const v = chip.dataset.vendor;
    if (v === "__ALL__") {
      state.filters.vendors.clear();
    } else {
      if (state.filters.vendors.has(v)) state.filters.vendors.delete(v);
      else state.filters.vendors.add(v);
    }
    pruneSelectedAccounts();
    renderFilterControls();
    renderAll();
  });

  // Auth mode chips
  document.getElementById("auth-mode-chips")?.addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const m = chip.dataset.authmode;
    if (m === "__ALL__") {
      state.filters.authModes.clear();
    } else {
      if (state.filters.authModes.has(m)) state.filters.authModes.delete(m);
      else state.filters.authModes.add(m);
    }
    pruneSelectedAccounts();
    renderFilterControls();
    renderAll();
  });

  // Account chips
  document.getElementById("account-chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const a = chip.dataset.account;
    if (a === "__ALL__") {
      state.filters.accounts.clear();
    } else {
      if (state.filters.accounts.has(a)) state.filters.accounts.delete(a);
      else state.filters.accounts.add(a);
    }
    renderFilterControls();
    renderAll();
  });

  // Host chips
  document.getElementById("host-chips").addEventListener("click", (e) => {
    const chip = e.target.closest(".chip");
    if (!chip) return;
    const h = chip.dataset.host;
    const hosts = state.data?.dicts?.hosts || [];
    if (!state.filters.hosts) state.filters.hosts = new Set();
    if (h === "__ALL__") {
      state.filters.hosts = new Set(hosts);
    } else {
      if (state.filters.hosts.has(h)) state.filters.hosts.delete(h);
      else state.filters.hosts.add(h);
    }
    renderFilterControls();
    renderAll();
  });

  // Project dropdown
  const projBtn = document.getElementById("project-dropdown-btn");
  const projPanel = document.getElementById("project-dropdown-panel");
  projBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = projPanel.classList.toggle("hidden");
    projBtn.setAttribute("aria-expanded", String(!open));
    document.getElementById("bucket-dropdown-panel").classList.add("hidden");
  });
  projPanel.addEventListener("click", (e) => e.stopPropagation());
  document.getElementById("project-search").addEventListener("input", (e) => {
    state.projectSearch = e.target.value;
    renderProjectDropdownOptions();
  });
  document.getElementById("project-clear-btn").addEventListener("click", () => {
    state.filters.projects.clear();
    renderProjectDropdownOptions();
    renderAll();
  });
  document.getElementById("project-options").addEventListener("change", (e) => {
    const cb = e.target;
    if (!cb || cb.type !== "checkbox") return;
    if (cb.checked) state.filters.projects.add(cb.value);
    else state.filters.projects.delete(cb.value);
    renderProjectDropdownOptions();
    renderAll();
  });

  // Quota window scope toggle (all | 5h | total)
  document.getElementById("quota-window-scope").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.quotaWindowScope = btn.dataset.qscope || "all";
    const { rows, bounds } = filterCubeRows();
    renderQuotaHistorySection(bounds, computeActiveVendorAccounts(rows));
  });

  // Quota bucket dropdown
  const bktBtn = document.getElementById("bucket-dropdown-btn");
  const bktPanel = document.getElementById("bucket-dropdown-panel");
  bktBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = bktPanel.classList.toggle("hidden");
    bktBtn.setAttribute("aria-expanded", String(!open));
    projPanel.classList.add("hidden");
  });
  bktPanel.addEventListener("click", (e) => e.stopPropagation());
  document.getElementById("bucket-select-all").addEventListener("click", () => {
    const { rows, bounds } = filterCubeRows();
    const activePairs = computeActiveVendorAccounts(rows);
    for (const k of getMatchingQuotaSeriesKeys(activePairs)) {
      state.deselectedBuckets.delete(k);
    }
    renderQuotaHistorySection(bounds, activePairs);
  });
  document.getElementById("bucket-clear-all").addEventListener("click", () => {
    const { rows, bounds } = filterCubeRows();
    const activePairs = computeActiveVendorAccounts(rows);
    for (const k of getMatchingQuotaSeriesKeys(activePairs)) {
      state.deselectedBuckets.add(k);
    }
    renderQuotaHistorySection(bounds, activePairs);
  });
  document.getElementById("bucket-options").addEventListener("change", (e) => {
    const cb = e.target;
    if (!cb || cb.type !== "checkbox") return;
    if (cb.checked) state.deselectedBuckets.delete(cb.value);
    else state.deselectedBuckets.add(cb.value);
    const { rows, bounds } = filterCubeRows();
    renderQuotaHistorySection(bounds, computeActiveVendorAccounts(rows));
  });

  // Close popovers on outside click
  document.addEventListener("click", () => {
    projPanel.classList.add("hidden");
    bktPanel.classList.add("hidden");
  });

  // Cost trend stack selector
  document.getElementById("trend-stack-by").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.trendStackBy = btn.dataset.stack;
    const { rows, bounds } = filterCubeRows();
    renderOverview(rows, bounds);
  });

  // Token trend stack selector
  document.getElementById("token-stack-by").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.tokenStackBy = btn.dataset.stack;
    const { rows, bounds } = filterCubeRows();
    renderOverview(rows, bounds);
  });

  // Calibration window toggle
  document.getElementById("cal-window-toggle").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.calWindow = btn.dataset.calWin;
    document.querySelectorAll("#cal-window-toggle .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    const { rows } = filterCubeRows();
    renderCalibrationCards(computeActiveVendorAccounts(rows));
  });

  // Subagent compare dimension toggle
  document.getElementById("sub-compare-dim").addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn) return;
    state.subCompareDim = btn.dataset.dim;
    document.querySelectorAll("#sub-compare-dim .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    const { rows } = filterCubeRows();
    renderSubagentView(rows);
  });

  // Model ledger search & expand
  document.getElementById("model-search").addEventListener("input", (e) => {
    state.modelSearch = e.target.value;
    const { rows } = filterCubeRows();
    renderModelLedger(rows);
  });
  document.getElementById("model-ledger-tbody").addEventListener("click", (e) => {
    const row = e.target.closest("tr[data-model-row]");
    if (!row) return;
    const fam = row.dataset.modelRow;
    if (state.expandedModels.has(fam)) state.expandedModels.delete(fam);
    else state.expandedModels.add(fam);
    const { rows } = filterCubeRows();
    renderModelLedger(rows);
  });

  // Project click to toggle global filter
  document.getElementById("project-tbody").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-toggle-project]");
    if (!btn) return;
    const proj = btn.dataset.toggleProject;
    if (state.filters.projects.has(proj)) state.filters.projects.delete(proj);
    else state.filters.projects.add(proj);
    renderFilterControls();
    renderAll();
  });

  // Session search & expand
  document.getElementById("session-search").addEventListener("input", (e) => {
    state.sessionSearch = e.target.value;
    const { rows } = filterCubeRows();
    renderProjectsAndSessionsView(rows);
  });
  document.getElementById("session-tbody").addEventListener("click", (e) => {
    const row = e.target.closest("tr[data-session-row]");
    if (!row) return;
    const sid = row.dataset.sessionRow;
    if (state.expandedSessions.has(sid)) state.expandedSessions.delete(sid);
    else state.expandedSessions.add(sid);
    const { rows } = filterCubeRows();
    renderProjectsAndSessionsView(rows);
  });

  // Table sort handlers
  setupSortHandlers("model-ledger-table", "models");
  setupSortHandlers("subagent-table", "subagents");
  setupSortHandlers("project-table", "projects");
  setupSortHandlers("session-table", "sessions");
}

// ==================== Bootstrap ====================

initEvents();
loadData(false);

// Auto-refresh every 5 minutes ONLY while page is visible
setInterval(() => {
  if (document.visibilityState === "visible") {
    loadData(false);
  }
}, AUTO_REFRESH_MS);

// Keep quota countdowns & freshness badge fresh every 60s when visible
setInterval(() => {
  if (document.visibilityState === "visible" && state.data) {
    updateHeaderFreshness(state.data);
    if (state.activeTab === "overview") {
      const { rows } = filterCubeRows();
      renderQuotaCards(computeActiveVendorAccounts(rows));
    }
  }
}, 60 * 1000);
