// ECharts 5 wrapper for usage-hub desktop dashboard (Light Theme)

const chartInstances = new Map();
const chartObservers = new Map();

const PALETTE = [
  "#0284c7",
  "#ea580c",
  "#059669",
  "#4f46e5",
  "#d97706",
  "#e11d48",
  "#7c3aed",
  "#0d9488",
  "#db2777",
  "#64748b",
];

const VENDOR_COLORS = {
  antigravity: "#0284c7",
  claude: "#ea580c",
  codex: "#059669",
};

// Price-tiered semantic palette: Expensive -> Cheap (Red -> Orange -> Yellow -> Green)
// Within each color band, different model providers use subtle hue/shade shifts + subtle decals.
const MODEL_TIER_PALETTES = {
  red: {
    anthropic: ["#be123c", "#9f1239", "#e11d48"],
    google: ["#f43f5e", "#e11d48", "#fb7185"],
    openai: ["#dc2626", "#b91c1c", "#ef4444"],
    deepseek: ["#b91c1c", "#dc2626"],
    other: ["#dc2626", "#be123c"],
  },
  orange: {
    anthropic: ["#c2410c", "#9a3412", "#ea580c"],
    google: ["#f97316", "#ea580c", "#fb923c"],
    openai: ["#d97706", "#b45309", "#ea580c"],
    deepseek: ["#ea580c", "#f97316"],
    other: ["#ea580c", "#f97316"],
  },
  yellow: {
    anthropic: ["#ca8a04", "#a16207", "#eab308"],
    google: ["#eab308", "#d97706", "#ca8a04"],
    openai: ["#f59e0b", "#d97706", "#eab308"],
    deepseek: ["#ca8a04", "#eab308"],
    other: ["#eab308", "#ca8a04"],
  },
  green: {
    anthropic: ["#059669", "#047857", "#10b981"],
    google: ["#16a34a", "#15803d", "#22c55e"],
    openai: ["#0d9488", "#0f766e", "#14b8a6"],
    deepseek: ["#65a30d", "#4d7c0f", "#84cc16"],
    other: ["#16a34a", "#059669"],
  },
  gray: {
    anthropic: ["#64748b"],
    google: ["#64748b"],
    openai: ["#64748b"],
    deepseek: ["#64748b"],
    other: ["#64748b"],
  },
};

const BAND_META = {
  red: { label: "旗舰 · 极贵", shortLabel: "极贵", cls: "tier-red", order: 0 },
  orange: { label: "重型 · 较贵", shortLabel: "较贵", cls: "tier-orange", order: 1 },
  yellow: { label: "均衡 · 中档", shortLabel: "中档", cls: "tier-yellow", order: 2 },
  green: { label: "轻量 · 便宜", shortLabel: "便宜", cls: "tier-green", order: 3 },
  gray: { label: "无公开价", shortLabel: "未定价", cls: "tier-gray", order: 4 },
};

function hashStr(str) {
  let h = 2166136261;
  const s = String(str || "");
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function inferModelProvider(family, priceSpec, vendorHint = "") {
  const pv = String(priceSpec?.vendor || "").toLowerCase();
  if (pv === "anthropic" || pv === "google" || pv === "openai" || pv === "deepseek") return pv;
  const fam = String(family || "").toLowerCase();
  if (fam.startsWith("claude")) return "anthropic";
  if (fam.startsWith("gemini") || fam.startsWith("orchestrator")) return "google";
  if (fam.startsWith("deepseek")) return "deepseek";
  if (fam.startsWith("gpt") || fam.startsWith("o3") || fam.startsWith("o4") || fam.startsWith("codex")) return "openai";
  const vh = String(vendorHint || "").toLowerCase();
  if (vh === "claude") return "anthropic";
  if (vh === "antigravity") return "google";
  if (vh === "codex") return "openai";
  return "other";
}

function providerDecal(provider) {
  if (provider === "google") {
    return {
      symbol: "rect",
      dashArrayX: [1, 0],
      dashArrayY: [2, 5],
      rotation: Math.PI / 4,
      color: "rgba(255, 255, 255, 0.24)",
    };
  }
  if (provider === "openai") {
    return {
      symbol: "circle",
      symbolSize: 0.45,
      dashArrayX: [1, 4],
      dashArrayY: [1, 4],
      color: "rgba(255, 255, 255, 0.28)",
    };
  }
  if (provider === "deepseek") {
    return {
      symbol: "rect",
      dashArrayX: [1, 0],
      dashArrayY: [2, 5],
      rotation: -Math.PI / 4,
      color: "rgba(255, 255, 255, 0.26)",
    };
  }
  return undefined; // anthropic: solid fill
}

export function getModelVisual(family, priceSpec, vendorHint = "") {
  const provider = inferModelProvider(family, priceSpec, vendorHint);
  const out = priceSpec?.out != null ? Number(priceSpec.out) : null;
  const inp = priceSpec?.inp != null ? Number(priceSpec.inp) : null;
  const effOut = out != null ? out : inp != null ? inp * 5 : null;

  let band = "gray";
  if (effOut != null) {
    if (effOut >= 40) band = "red";
    else if (effOut >= 15) band = "orange";
    else if (effOut >= 5) band = "yellow";
    else band = "green";
  }

  const shades = MODEL_TIER_PALETTES[band][provider] || MODEL_TIER_PALETTES[band].other;
  const color = shades[hashStr(family) % shades.length];
  const meta = BAND_META[band];
  return {
    band,
    provider,
    color,
    decal: providerDecal(provider),
    label: meta.label,
    shortLabel: meta.shortLabel,
    cls: meta.cls,
    order: meta.order,
  };
}

const LIGHT_TOOLTIP_STYLE = {
  backgroundColor: "#ffffff",
  borderColor: "#cbd5e1",
  borderWidth: 1,
  extraCssText: "box-shadow: 0 8px 24px rgba(15, 23, 42, 0.12); border-radius: 8px;",
  textStyle: { color: "#0f172a", fontSize: 13, fontFamily: "JetBrains Mono, monospace" },
};

const AXIS_LINE_COLOR = "#cbd5e1";
const SPLIT_LINE_COLOR = "#e2e8f0";
const AXIS_LABEL_COLOR = "#475569";
const CATEGORY_LABEL_COLOR = "#1e293b";

function escHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtUsd(val) {
  if (val == null || Number.isNaN(val)) return "—";
  const abs = Math.abs(val);
  if (abs > 0 && abs < 0.01) return `$${val.toFixed(4)}`;
  return `$${val.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtTokens(val) {
  const v = Number(val) || 0;
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return Math.round(v).toLocaleString("en-US");
}

function fmtTokensAxis(val) {
  const v = Number(val) || 0;
  if (v === 0) return "0";
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(0)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(Math.round(v));
}

function fmtShanghai(tsSec, withDate = true) {
  const d = new Date((tsSec + 28800) * 1000);
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mi = String(d.getUTCMinutes()).padStart(2, "0");
  return withDate ? `${mo}/${da} ${hh}:${mi}` : `${hh}:${mi}`;
}

function ensureChart(container) {
  if (!container) return null;
  if (typeof window.echarts === "undefined" || window.__ECHARTS_FAILED__) {
    disposeChart(container);
    container.innerHTML = `<div class="chart-empty">ECharts CDN 加载失败或处于离线状态，图表暂不可用（表格与数据统计仍可正常使用）。</div>`;
    return null;
  }

  let inst = chartInstances.get(container);
  if (!inst || inst.isDisposed()) {
    container.innerHTML = "";
    inst = window.echarts.init(container, null, { renderer: "canvas" });
    chartInstances.set(container, inst);

    if (!chartObservers.has(container) && typeof ResizeObserver !== "undefined") {
      let rafId = 0;
      const ro = new ResizeObserver(() => {
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          const cur = chartInstances.get(container);
          if (cur && !cur.isDisposed() && container.offsetWidth > 0) {
            cur.resize();
          }
        });
      });
      ro.observe(container);
      chartObservers.set(container, ro);
    }
  }
  return inst;
}

export function disposeChart(container) {
  const inst = chartInstances.get(container);
  if (inst && !inst.isDisposed()) {
    inst.dispose();
  }
  chartInstances.delete(container);
}

export function showChartEmpty(container, message) {
  if (!container) return;
  disposeChart(container);
  container.innerHTML = `<div class="chart-empty">${escHtml(message)}</div>`;
}

export function resizeAllCharts() {
  for (const [container, inst] of chartInstances.entries()) {
    if (inst && !inst.isDisposed() && container.offsetWidth > 0) {
      inst.resize();
    }
  }
}

export function renderCostTrendChart(container, payload) {
  const { labels, series, metric = "cost" } = payload || {};
  const isTokens = metric === "tokens";
  if (!labels || labels.length === 0 || !series || series.length === 0) {
    showChartEmpty(container, isTokens ? "当前筛选条件下暂无 Token 趋势数据" : "当前筛选条件下暂无费用趋势数据");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;
  const fmtVal = isTokens ? fmtTokens : fmtUsd;

  const option = {
    backgroundColor: "transparent",
    animationDuration: 140,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...LIGHT_TOOLTIP_STYLE,
      formatter(params) {
        if (!params || !params.length) return "";
        const title = escHtml(params[0].axisValueLabel || "");
        let total = 0;
        const rows = [];
        for (const p of params) {
          const v = Number(p.value) || 0;
          total += v;
          if (v > 0) {
            rows.push({ name: p.seriesName, color: p.color, val: v });
          }
        }
        rows.sort((a, b) => b.val - a.val);
        const lines = rows
          .slice(0, 12)
          .map(
            (r) =>
              `<div style="display:flex;justify-content:space-between;gap:16px;line-height:1.55;"><span><span style="display:inline-block;width:9px;height:9px;border-radius:2px;background:${r.color};margin-right:7px;"></span>${escHtml(r.name)}</span><span>${fmtVal(r.val)}</span></div>`
          )
          .join("");
        const extra = rows.length > 12 ? `<div style="color:#64748b;font-size:12px;">…另有 ${rows.length - 12} 项</div>` : "";
        return `<div style="font-weight:700;margin-bottom:6px;border-bottom:1px solid #e2e8f0;padding-bottom:5px;color:#0f172a;">${title} · 合计 ${fmtVal(total)}</div>${lines}${extra}`;
      },
    },
    legend: {
      type: "scroll",
      top: 0,
      textStyle: { color: AXIS_LABEL_COLOR, fontSize: 12.5 },
      pageTextStyle: { color: AXIS_LABEL_COLOR },
      icon: "roundRect",
      itemWidth: 12,
      itemHeight: 9,
    },
    grid: {
      left: 62,
      right: 16,
      top: 40,
      bottom: 32,
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: AXIS_LINE_COLOR } },
      axisLabel: { color: AXIS_LABEL_COLOR, fontSize: 12, fontFamily: "JetBrains Mono, monospace" },
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: SPLIT_LINE_COLOR } },
      axisLabel: {
        color: AXIS_LABEL_COLOR,
        fontSize: 12,
        fontFamily: "JetBrains Mono, monospace",
        formatter: isTokens ? fmtTokensAxis : (v) => `$${v}`,
      },
    },
    series: series.map((s, idx) => ({
      name: s.name,
      type: "bar",
      stack: "cost",
      barMaxWidth: 30,
      itemStyle: {
        color: s.color || VENDOR_COLORS[s.key] || PALETTE[idx % PALETTE.length],
        ...(s.decal ? { decal: s.decal } : {}),
        borderRadius: [2, 2, 0, 0],
      },
      data: s.data,
    })),
  };

  chart.setOption(option, true);
}

export function renderQuotaHistoryChart(container, seriesItems) {
  if (!seriesItems || seriesItems.length === 0) {
    showChartEmpty(container, "当前无匹配的额度历史曲线数据（请勾选至少一个额度桶）");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;

  const totalPts = seriesItems.reduce((acc, it) => acc + (it.points?.length || 0), 0);

  const option = {
    backgroundColor: "transparent",
    animation: totalPts <= 400,
    animationDuration: 140,
    tooltip: {
      trigger: "axis",
      ...LIGHT_TOOLTIP_STYLE,
      formatter(params) {
        if (!params || !params.length) return "";
        const tsMs = params[0].value?.[0];
        const header = tsMs ? fmtShanghai(tsMs / 1000, true) : "";
        const lines = params
          .map((p) => {
            const pct = Number(p.value?.[1] ?? 0);
            const usedUsd = p.value?.[2];
            const limitUsd = p.value?.[3];
            const usdPart = usedUsd != null && limitUsd != null ? ` (${fmtUsd(usedUsd)}/${fmtUsd(limitUsd)})` : "";
            return `<div style="display:flex;justify-content:space-between;gap:14px;line-height:1.55;"><span><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${p.color};margin-right:7px;"></span>${escHtml(p.seriesName)}</span><span>已用 ${pct.toFixed(1)}% · 剩 ${(100 - pct).toFixed(1)}%${usdPart}</span></div>`;
          })
          .join("");
        return `<div style="font-weight:700;margin-bottom:6px;border-bottom:1px solid #e2e8f0;padding-bottom:5px;color:#0f172a;">${header} (Asia/Shanghai)</div>${lines}`;
      },
    },
    legend: {
      type: "scroll",
      top: 0,
      textStyle: { color: AXIS_LABEL_COLOR, fontSize: 12.5 },
      pageTextStyle: { color: AXIS_LABEL_COLOR },
    },
    grid: {
      left: 50,
      right: 16,
      top: 40,
      bottom: 32,
    },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: AXIS_LINE_COLOR } },
      axisLabel: {
        color: AXIS_LABEL_COLOR,
        fontSize: 12,
        fontFamily: "JetBrains Mono, monospace",
        formatter: (val) => fmtShanghai(val / 1000, true),
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      splitLine: { lineStyle: { color: SPLIT_LINE_COLOR } },
      axisLabel: {
        color: AXIS_LABEL_COLOR,
        fontSize: 12,
        fontFamily: "JetBrains Mono, monospace",
        formatter: "{value}%",
      },
    },
    series: seriesItems.map((item, idx) => ({
      name: item.label,
      type: "line",
      sampling: item.points.length > 300 ? "lttb" : undefined,
      showSymbol: item.points.length <= 20,
      symbolSize: 5,
      lineStyle: { width: 2.2 },
      itemStyle: { color: item.color || PALETTE[idx % PALETTE.length] },
      data: item.points.map((pt) => [pt[0] * 1000, Number(pt[1].toFixed(2)), pt[3], pt[4]]),
    })),
  };

  chart.setOption(option, true);
}

export function renderSubagentCompareChart(container, rows) {
  if (!rows || rows.length === 0) {
    showChartEmpty(container, "当前筛选条件下暂无主/子 Agent 对比数据");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;

  const sorted = [...rows].reverse();
  const categories = sorted.map((r) => r.label);
  const mainData = sorted.map((r) => Number(r.mainCost.toFixed(4)));
  const subData = sorted.map((r) => Number(r.subCost.toFixed(4)));

  const option = {
    backgroundColor: "transparent",
    animationDuration: 140,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...LIGHT_TOOLTIP_STYLE,
      formatter(params) {
        if (!params || !params.length) return "";
        const name = escHtml(params[0].axisValueLabel);
        const m = Number(params[0]?.value || 0);
        const s = Number(params[1]?.value || 0);
        const tot = m + s;
        const subPct = tot > 0 ? ((s / tot) * 100).toFixed(1) : "0.0";
        return `<div style="font-weight:700;margin-bottom:5px;color:#0f172a;">${name}</div>
          <div>主 Agent: ${fmtUsd(m)}</div>
          <div>子 Agent: ${fmtUsd(s)} (${subPct}%)</div>
          <div style="border-top:1px solid #e2e8f0;margin-top:5px;padding-top:5px;font-weight:600;">合计: ${fmtUsd(tot)}</div>`;
      },
    },
    legend: {
      top: 0,
      textStyle: { color: AXIS_LABEL_COLOR, fontSize: 12.5 },
      data: ["主 Agent", "子 Agent"],
    },
    grid: {
      left: 145,
      right: 20,
      top: 38,
      bottom: 28,
    },
    xAxis: {
      type: "value",
      splitLine: { lineStyle: { color: SPLIT_LINE_COLOR } },
      axisLabel: { color: AXIS_LABEL_COLOR, fontSize: 12, fontFamily: "JetBrains Mono, monospace", formatter: (v) => `$${v}` },
    },
    yAxis: {
      type: "category",
      data: categories,
      axisLine: { lineStyle: { color: AXIS_LINE_COLOR } },
      axisLabel: { color: CATEGORY_LABEL_COLOR, fontSize: 13 },
    },
    series: [
      {
        name: "主 Agent",
        type: "bar",
        stack: "total",
        barMaxWidth: 24,
        itemStyle: { color: "#0284c7" },
        data: mainData,
      },
      {
        name: "子 Agent",
        type: "bar",
        stack: "total",
        barMaxWidth: 24,
        itemStyle: { color: "#4f46e5" },
        data: subData,
      },
    ],
  };

  chart.setOption(option, true);
}

export function renderSubagentPieChart(container, modelRows) {
  const valid = (modelRows || []).filter((r) => r.cost > 0);
  if (valid.length === 0) {
    showChartEmpty(container, "暂无子 Agent 费用分布数据");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;

  const sorted = [...valid].sort((a, b) => b.cost - a.cost);
  const top = sorted.slice(0, 7);
  const restCost = sorted.slice(7).reduce((acc, r) => acc + r.cost, 0);
  const pieData = top.map((r) => ({
    name: r.family,
    value: Number(r.cost.toFixed(4)),
    itemStyle: {
      ...(r.color ? { color: r.color } : {}),
      ...(r.decal ? { decal: r.decal } : {}),
      borderColor: "#ffffff",
      borderWidth: 2,
    },
  }));
  if (restCost > 0) {
    pieData.push({
      name: "其他模型",
      value: Number(restCost.toFixed(4)),
      itemStyle: { color: "#94a3b8", borderColor: "#ffffff", borderWidth: 2 },
    });
  }

  const option = {
    backgroundColor: "transparent",
    animationDuration: 140,
    tooltip: {
      trigger: "item",
      ...LIGHT_TOOLTIP_STYLE,
      formatter: (p) => `${escHtml(p.name)}<br/>费用: ${fmtUsd(p.value)} (${p.percent}%)`,
    },
    legend: {
      type: "scroll",
      bottom: 0,
      textStyle: { color: AXIS_LABEL_COLOR, fontSize: 12 },
      itemWidth: 10,
      itemHeight: 9,
    },
    color: PALETTE,
    series: [
      {
        name: "子 Agent 费用占比",
        type: "pie",
        radius: ["44%", "70%"],
        center: ["50%", "42%"],
        label: { show: false },
        itemStyle: { borderColor: "#ffffff", borderWidth: 2 },
        data: pieData,
      },
    ],
  };

  chart.setOption(option, true);
}

export function renderSubagentAvgChart(container, modelRows) {
  const valid = (modelRows || []).filter((r) => r.req > 0 && r.cost > 0);
  if (valid.length === 0) {
    showChartEmpty(container, "暂无单次均价对比数据");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;

  const top = [...valid].sort((a, b) => b.avgCost - a.avgCost).slice(0, 8).reverse();

  const option = {
    backgroundColor: "transparent",
    animationDuration: 140,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      ...LIGHT_TOOLTIP_STYLE,
      formatter(params) {
        const p = params?.[0];
        if (!p) return "";
        const item = top[p.dataIndex];
        return `<div style="font-weight:700;color:#0f172a;margin-bottom:4px;">${escHtml(item.family)}</div>
          <div>单次均价: ${fmtUsd(item.avgCost)}/次</div>
          <div>子调用数: ${item.req.toLocaleString()}</div>
          <div>模型层级: ${escHtml(item.tierLabel || (item.isHeavy ? "重模型" : "常规/轻模型"))}</div>`;
      },
    },
    grid: {
      left: 140,
      right: 18,
      top: 16,
      bottom: 28,
    },
    xAxis: {
      type: "value",
      splitLine: { lineStyle: { color: SPLIT_LINE_COLOR } },
      axisLabel: { color: AXIS_LABEL_COLOR, fontSize: 12, fontFamily: "JetBrains Mono, monospace", formatter: (v) => `$${v}` },
    },
    yAxis: {
      type: "category",
      data: top.map((r) => r.family),
      axisLine: { lineStyle: { color: AXIS_LINE_COLOR } },
      axisLabel: { color: CATEGORY_LABEL_COLOR, fontSize: 12.5 },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 18,
        data: top.map((r) => ({
          value: Number(r.avgCost.toFixed(4)),
          itemStyle: {
            color: r.color || (r.isHeavy ? "#e11d48" : "#059669"),
            ...(r.decal ? { decal: r.decal } : {}),
            borderRadius: [0, 3, 3, 0],
          },
        })),
      },
    ],
  };

  chart.setOption(option, true);
}
