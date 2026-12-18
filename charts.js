// ECharts 5 wrapper for usage-hub desktop dashboard

const chartInstances = new Map();
const chartObservers = new Map();

const PALETTE = [
  "#38bdf8",
  "#fb923c",
  "#34d399",
  "#818cf8",
  "#fbbf24",
  "#fb7185",
  "#a78bfa",
  "#2dd4bf",
  "#f472b6",
  "#94a3b8",
];

const VENDOR_COLORS = {
  antigravity: "#38bdf8",
  claude: "#fb923c",
  codex: "#34d399",
};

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

function fmtShanghai(tsSec, withDate = true) {
  const d = new Date(tsSec * 1000);
  const opts = withDate
    ? { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }
    : { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", hour12: false };
  return new Intl.DateTimeFormat("zh-CN", opts).format(d);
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
      const ro = new ResizeObserver(() => {
        const cur = chartInstances.get(container);
        if (cur && !cur.isDisposed() && container.offsetWidth > 0) {
          cur.resize();
        }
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
  const { labels, series } = payload || {};
  if (!labels || labels.length === 0 || !series || series.length === 0) {
    showChartEmpty(container, "当前筛选条件下暂无费用趋势数据");
    return;
  }

  const chart = ensureChart(container);
  if (!chart) return;

  const option = {
    backgroundColor: "transparent",
    animationDuration: 260,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: "#0f172a",
      borderColor: "rgba(148,163,184,0.28)",
      borderWidth: 1,
      textStyle: { color: "#f1f5f9", fontSize: 12, fontFamily: "JetBrains Mono, monospace" },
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
              `<div style="display:flex;justify-content:space-between;gap:14px;"><span><span style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${r.color};margin-right:6px;"></span>${escHtml(r.name)}</span><span>${fmtUsd(r.val)}</span></div>`
          )
          .join("");
        const extra = rows.length > 12 ? `<div style="color:#94a3b8;font-size:11px;">…另有 ${rows.length - 12} 项</div>` : "";
        return `<div style="font-weight:600;margin-bottom:5px;border-bottom:1px solid rgba(148,163,184,0.2);padding-bottom:4px;">${title} · 合计 ${fmtUsd(total)}</div>${lines}${extra}`;
      },
    },
    legend: {
      type: "scroll",
      top: 0,
      textStyle: { color: "#94a3b8", fontSize: 11 },
      pageTextStyle: { color: "#94a3b8" },
      icon: "roundRect",
      itemWidth: 10,
      itemHeight: 8,
    },
    grid: {
      left: 52,
      right: 14,
      top: 34,
      bottom: 28,
    },
    xAxis: {
      type: "category",
      data: labels,
      axisLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
      axisLabel: { color: "#94a3b8", fontSize: 11, fontFamily: "JetBrains Mono, monospace" },
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        fontFamily: "JetBrains Mono, monospace",
        formatter: (v) => `$${v}`,
      },
    },
    series: series.map((s, idx) => ({
      name: s.name,
      type: "bar",
      stack: "cost",
      barMaxWidth: 28,
      itemStyle: {
        color: s.color || VENDOR_COLORS[s.key] || PALETTE[idx % PALETTE.length],
        borderRadius: [1, 1, 0, 0],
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

  const option = {
    backgroundColor: "transparent",
    animationDuration: 260,
    tooltip: {
      trigger: "axis",
      backgroundColor: "#0f172a",
      borderColor: "rgba(148,163,184,0.28)",
      borderWidth: 1,
      textStyle: { color: "#f1f5f9", fontSize: 11.5, fontFamily: "JetBrains Mono, monospace" },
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
            return `<div style="display:flex;justify-content:space-between;gap:12px;"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px;"></span>${escHtml(p.seriesName)}</span><span>已用 ${pct.toFixed(1)}% · 剩 ${(100 - pct).toFixed(1)}%${usdPart}</span></div>`;
          })
          .join("");
        return `<div style="font-weight:600;margin-bottom:5px;border-bottom:1px solid rgba(148,163,184,0.2);padding-bottom:4px;">${header} (Asia/Shanghai)</div>${lines}`;
      },
    },
    legend: {
      type: "scroll",
      top: 0,
      textStyle: { color: "#94a3b8", fontSize: 11 },
      pageTextStyle: { color: "#94a3b8" },
    },
    grid: {
      left: 44,
      right: 14,
      top: 34,
      bottom: 28,
    },
    xAxis: {
      type: "time",
      axisLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        fontFamily: "JetBrains Mono, monospace",
        formatter: (val) => fmtShanghai(val / 1000, true),
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
      axisLabel: {
        color: "#94a3b8",
        fontSize: 11,
        fontFamily: "JetBrains Mono, monospace",
        formatter: "{value}%",
      },
    },
    series: seriesItems.map((item, idx) => ({
      name: item.label,
      type: "line",
      showSymbol: item.points.length <= 20,
      symbolSize: 5,
      lineStyle: { width: 2 },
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

  const sorted = [...rows].reverse(); // bottom-to-top for horizontal bar so highest is on top
  const categories = sorted.map((r) => r.label);
  const mainData = sorted.map((r) => Number(r.mainCost.toFixed(4)));
  const subData = sorted.map((r) => Number(r.subCost.toFixed(4)));

  const option = {
    backgroundColor: "transparent",
    animationDuration: 260,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: "#0f172a",
      borderColor: "rgba(148,163,184,0.28)",
      borderWidth: 1,
      textStyle: { color: "#f1f5f9", fontSize: 12, fontFamily: "JetBrains Mono, monospace" },
      formatter(params) {
        if (!params || !params.length) return "";
        const name = escHtml(params[0].axisValueLabel);
        const m = Number(params[0]?.value || 0);
        const s = Number(params[1]?.value || 0);
        const tot = m + s;
        const subPct = tot > 0 ? ((s / tot) * 100).toFixed(1) : "0.0";
        return `<div style="font-weight:600;margin-bottom:4px;">${name}</div>
          <div>主 Agent: ${fmtUsd(m)}</div>
          <div>子 Agent: ${fmtUsd(s)} (${subPct}%)</div>
          <div style="border-top:1px solid rgba(148,163,184,0.2);margin-top:4px;padding-top:4px;">合计: ${fmtUsd(tot)}</div>`;
      },
    },
    legend: {
      top: 0,
      textStyle: { color: "#94a3b8", fontSize: 11 },
      data: ["主 Agent", "子 Agent"],
    },
    grid: {
      left: 120,
      right: 18,
      top: 32,
      bottom: 24,
    },
    xAxis: {
      type: "value",
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
      axisLabel: { color: "#94a3b8", fontSize: 11, fontFamily: "JetBrains Mono, monospace", formatter: (v) => `$${v}` },
    },
    yAxis: {
      type: "category",
      data: categories,
      axisLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
      axisLabel: { color: "#cbd5e1", fontSize: 11.5 },
    },
    series: [
      {
        name: "主 Agent",
        type: "bar",
        stack: "total",
        barMaxWidth: 22,
        itemStyle: { color: "#38bdf8" },
        data: mainData,
      },
      {
        name: "子 Agent",
        type: "bar",
        stack: "total",
        barMaxWidth: 22,
        itemStyle: { color: "#818cf8" },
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
  const top = sorted.slice(0, 6);
  const restCost = sorted.slice(6).reduce((acc, r) => acc + r.cost, 0);
  const pieData = top.map((r) => ({ name: r.family, value: Number(r.cost.toFixed(4)) }));
  if (restCost > 0) {
    pieData.push({ name: "其他模型", value: Number(restCost.toFixed(4)) });
  }

  const option = {
    backgroundColor: "transparent",
    animationDuration: 260,
    tooltip: {
      trigger: "item",
      backgroundColor: "#0f172a",
      borderColor: "rgba(148,163,184,0.28)",
      borderWidth: 1,
      textStyle: { color: "#f1f5f9", fontSize: 11.5, fontFamily: "JetBrains Mono, monospace" },
      formatter: (p) => `${escHtml(p.name)}<br/>费用: ${fmtUsd(p.value)} (${p.percent}%)`,
    },
    legend: {
      type: "scroll",
      bottom: 0,
      textStyle: { color: "#94a3b8", fontSize: 10.5 },
      itemWidth: 9,
      itemHeight: 8,
    },
    color: PALETTE,
    series: [
      {
        name: "子 Agent 费用占比",
        type: "pie",
        radius: ["44%", "70%"],
        center: ["50%", "43%"],
        label: { show: false },
        itemStyle: { borderColor: "#111827", borderWidth: 2 },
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
    animationDuration: 260,
    tooltip: {
      trigger: "axis",
      axisPointer: { type: "shadow" },
      backgroundColor: "#0f172a",
      borderColor: "rgba(148,163,184,0.28)",
      borderWidth: 1,
      textStyle: { color: "#f1f5f9", fontSize: 11.5, fontFamily: "JetBrains Mono, monospace" },
      formatter(params) {
        const p = params?.[0];
        if (!p) return "";
        const item = top[p.dataIndex];
        return `<div style="font-weight:600;">${escHtml(item.family)}</div>
          <div>单次均价: ${fmtUsd(item.avgCost)}/次</div>
          <div>子调用数: ${item.req.toLocaleString()}</div>
          <div>模型层级: ${item.isHeavy ? "重模型" : "常规/轻模型"}</div>`;
      },
    },
    grid: {
      left: 115,
      right: 16,
      top: 14,
      bottom: 24,
    },
    xAxis: {
      type: "value",
      splitLine: { lineStyle: { color: "rgba(148,163,184,0.08)" } },
      axisLabel: { color: "#94a3b8", fontSize: 10.5, fontFamily: "JetBrains Mono, monospace", formatter: (v) => `$${v}` },
    },
    yAxis: {
      type: "category",
      data: top.map((r) => r.family),
      axisLine: { lineStyle: { color: "rgba(148,163,184,0.2)" } },
      axisLabel: { color: "#cbd5e1", fontSize: 11 },
    },
    series: [
      {
        type: "bar",
        barMaxWidth: 16,
        data: top.map((r) => ({
          value: Number(r.avgCost.toFixed(4)),
          itemStyle: { color: r.isHeavy ? "#fb7185" : "#34d399", borderRadius: [0, 2, 2, 0] },
        })),
      },
    ],
  };

  chart.setOption(option, true);
}
