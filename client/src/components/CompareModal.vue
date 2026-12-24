<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  MarkLineComponent,
  TooltipComponent
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  LineChart,
  DataZoomComponent,
  GridComponent,
  TooltipComponent,
  MarkLineComponent,
  CanvasRenderer
])

const props = defineProps({
  theme: { type: String, default: 'dark' }
})

const emit = defineEmits(['close'])

const STORAGE_KEY = 'market-board-compare-symbols'
const DEFAULT_SYMBOLS = ['DXJ', 'QQQ', 'QLD', 'TQQQ']
const QUICK_PRESETS = ['QQQM', 'SPYM', 'SPY', 'SMH', 'SOXQ', 'SCHD', 'GOOG', 'EWJ', '^N225']
const PALETTE = [
  '#3b82f6', // 蓝
  '#f59e0b', // 橙
  '#10b981', // 绿
  '#ef4444', // 红
  '#a855f7', // 紫
  '#06b6d4', // 青
  '#ec4899', // 粉
  '#84cc16'  // 黄绿
]

const periods = [
  { key: '1m', label: '1个月' },
  { key: '3m', label: '3个月' },
  { key: '6m', label: '6个月' },
  { key: 'ytd', label: '年初至今' },
  { key: '1y', label: '1年' },
  { key: '2y', label: '2年' },
  { key: '3y', label: '3年' },
  { key: '5y', label: '5年' },
  { key: '10y', label: '10年' },
  { key: 'max', label: '最大' }
]

const symbols = ref(loadSavedSymbols())
const inputCode = ref('')
const inputError = ref('')
const selectedPeriod = ref('5y')
const customStart = ref('')
const customEnd = ref('')
const useTotalReturn = ref(false)
const isFullscreen = ref(false)
const loading = ref(false)
const error = ref('')
const seriesMap = ref({})
const chartRoot = ref(null)

let chart = null
let resizeObserver = null
let fetchController = null

function loadSavedSymbols() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (Array.isArray(parsed) && parsed.length) return parsed.slice(0, 8)
  } catch { /* ignore */ }
  return [...DEFAULT_SYMBOLS]
}

function saveSymbols() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(symbols.value))
}

function localDate(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function computePresetRange(periodKey) {
  const end = localDate()
  if (periodKey === 'max') return { start: '', end }
  const now = new Date()
  if (periodKey === 'ytd') return { start: `${now.getFullYear()}-01-01`, end }
  const date = new Date(now)
  if (periodKey === '1m') date.setMonth(date.getMonth() - 1)
  else if (periodKey === '3m') date.setMonth(date.getMonth() - 3)
  else if (periodKey === '6m') date.setMonth(date.getMonth() - 6)
  else if (periodKey === '1y') date.setFullYear(date.getFullYear() - 1)
  else if (periodKey === '2y') date.setFullYear(date.getFullYear() - 2)
  else if (periodKey === '3y') date.setFullYear(date.getFullYear() - 3)
  else if (periodKey === '5y') date.setFullYear(date.getFullYear() - 5)
  else if (periodKey === '10y') date.setFullYear(date.getFullYear() - 10)
  return { start: localDate(date), end }
}

function selectPeriod(key) {
  selectedPeriod.value = key
  const { start, end } = computePresetRange(key)
  customStart.value = start
  customEnd.value = end
}

function onCustomDateChange() {
  selectedPeriod.value = 'custom'
}

function getColor(index) {
  return PALETTE[index % PALETTE.length]
}

function formatPrice(value, currency = 'USD') {
  if (!Number.isFinite(value)) return '--'
  const prefix = currency === 'CNY' ? '¥' : currency === 'JPY' ? '¥' : '$'
  if (value >= 1000) return `${prefix}${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return `${prefix}${value.toFixed(2)}`
}

function formatDiff(value) {
  if (!Number.isFinite(value)) return '--'
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}`
}

function formatPct(value) {
  if (!Number.isFinite(value)) return '--'
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function normalizeInput(raw) {
  return String(raw || '').trim().toUpperCase()
}

const activeSeriesList = computed(() =>
  symbols.value.map((sym, index) => {
    const entry = seriesMap.value[sym]
    return {
      symbol: sym,
      color: getColor(index),
      loading: !entry,
      error: entry?.error || '',
      data: entry && !entry.error ? entry : null
    }
  })
)

const activeRange = computed(() => {
  if (selectedPeriod.value === 'custom') {
    const s = customStart.value || ''
    const e = customEnd.value || localDate()
    return s && e && s > e ? { start: e, end: s } : { start: s, end: e }
  }
  return computePresetRange(selectedPeriod.value)
})

const computedComparison = computed(() => {
  const validItems = activeSeriesList.value.filter(item => item.data?.points?.length)
  if (!validItems.length) return { dates: [], lines: [], summary: [] }

  const { start, end } = activeRange.value
  const priceKey = useTotalReturn.value ? 'adjClose' : 'close'

  // 收集区间内所有交易日期的并集
  const dateSet = new Set()
  const perSymbolFiltered = validItems.map(item => {
    const pts = item.data.points.filter(pt => (!start || pt.date >= start) && (!end || pt.date <= end))
    for (const pt of pts) dateSet.add(pt.date)
    return { item, pts }
  })

  const dates = Array.from(dateSet).sort()
  if (!dates.length) return { dates: [], lines: [], summary: [] }

  const lines = []
  const summary = []

  for (const { item, pts } of perSymbolFiltered) {
    if (!pts.length) {
      summary.push({
        symbol: item.symbol,
        name: item.data.name,
        currency: item.data.currency,
        color: item.color,
        latestPrice: item.data.price,
        previousClose: item.data.previousClose,
        rangeChange: null,
        rangeChangePct: null,
        maxDrawdown: null,
        startDate: '--',
        endDate: '--'
      })
      continue
    }

    const baseVal = pts[0][priceKey]
    const baseClose = pts[0].close
    const lastPt = pts[pts.length - 1]
    const lastVal = lastPt[priceKey]

    // 计算区间最大回撤
    let peak = pts[0][priceKey]
    let maxDd = 0
    const mapByDate = new Map()
    for (const pt of pts) {
      const val = pt[priceKey]
      if (val > peak) peak = val
      const dd = (val - peak) / peak * 100
      if (dd < maxDd) maxDd = dd
      mapByDate.set(pt.date, {
        pct: Number(((val - baseVal) / baseVal * 100).toFixed(2)),
        price: pt.close
      })
    }

    // 对齐日期轴（某日若停牌或跨市场休市则沿用前一日数值，起始日前为 null）
    let lastKnown = null
    const chartValues = dates.map(d => {
      if (mapByDate.has(d)) {
        lastKnown = mapByDate.get(d)
        return lastKnown.pct
      }
      return lastKnown ? lastKnown.pct : null
    })
    const priceByDate = dates.map(d => (mapByDate.has(d) ? mapByDate.get(d).price : null))

    lines.push({
      symbol: item.symbol,
      name: item.data.name,
      currency: item.data.currency,
      color: item.color,
      values: chartValues,
      prices: priceByDate
    })

    summary.push({
      symbol: item.symbol,
      name: item.data.name,
      currency: item.data.currency,
      color: item.color,
      latestPrice: lastPt.close,
      previousClose: item.data.previousClose,
      rangeChange: lastPt.close - baseClose,
      rangeChangePct: (lastVal - baseVal) / baseVal * 100,
      maxDrawdown: maxDd,
      startDate: pts[0].date,
      endDate: lastPt.date
    })
  }

  return { dates, lines, summary }
})

const availablePresets = computed(() =>
  QUICK_PRESETS.filter(sym => !symbols.value.includes(sym))
)

function disposeChart() {
  resizeObserver?.disconnect()
  resizeObserver = null
  chart?.dispose()
  chart = null
}

function drawChart() {
  const { dates, lines } = computedComparison.value
  if (!chartRoot.value || !dates.length || !lines.length) {
    disposeChart()
    return
  }

  if (!chart) {
    chart = echarts.init(chartRoot.value)
    resizeObserver = new ResizeObserver(() => chart?.resize())
    resizeObserver.observe(chartRoot.value)
  }

  const isLight = props.theme === 'light'
  const axisColor = isLight ? '#64748b' : '#8aa3bf'
  const splitColor = isLight ? '#e8edf4' : '#1b2c42'

  chart.setOption({
    animation: true,
    animationDuration: 220,
    grid: { left: 58, right: 24, top: 24, bottom: 70 },
    dataZoom: [
      { type: 'inside', xAxisIndex: 0, filterMode: 'none' },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        height: 22,
        bottom: 10,
        borderColor: splitColor,
        backgroundColor: isLight ? '#f8fafc' : '#0a121f',
        fillerColor: isLight ? 'rgba(37, 99, 235, 0.14)' : 'rgba(59, 130, 246, 0.22)',
        handleStyle: {
          color: isLight ? '#ffffff' : '#1e3a5f',
          borderColor: isLight ? '#94a3b8' : '#60a5fa'
        },
        textStyle: { color: axisColor, fontSize: 11 }
      }
    ],
    tooltip: {
      trigger: 'axis',
      backgroundColor: isLight ? '#ffffff' : '#0f1b2b',
      borderColor: isLight ? '#cbd5e1' : '#2c4666',
      textStyle: { color: isLight ? '#0f172a' : '#e6f0fa', fontSize: 12 },
      formatter(params) {
        if (!Array.isArray(params) || !params.length) return ''
        const idx = params[0].dataIndex
        const date = dates[idx] || ''
        const sorted = [...params]
          .filter(p => Number.isFinite(p.value))
          .sort((a, b) => b.value - a.value)
        const rowsHtml = sorted.map(p => {
          const line = lines.find(l => l.symbol === p.seriesName)
          const px = line?.prices?.[idx]
          const pxText = Number.isFinite(px) ? ` <span style="opacity:.7">(${formatPrice(px, line.currency)})</span>` : ''
          const color = p.value >= 0 ? '#ef3f4d' : '#13a36f'
          return `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:3px;">
            <span><i style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px;"></i><b>${p.seriesName}</b>${pxText}</span>
            <b style="color:${color};font-variant-numeric:tabular-nums;">${formatPct(p.value)}</b>
          </div>`
        })
        return `<div style="font-weight:700;margin-bottom:4px;">${date}</div>${rowsHtml.join('')}`
      }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: dates,
      axisLine: { lineStyle: { color: splitColor } },
      axisTick: { show: false },
      axisLabel: { color: axisColor, fontSize: 11, hideOverlap: true }
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: splitColor, type: 'dashed' } },
      axisLabel: {
        color: axisColor,
        fontSize: 11,
        formatter: value => `${value > 0 ? '+' : ''}${value}%`
      }
    },
    series: lines.map((line, idx) => ({
      name: line.symbol,
      type: 'line',
      data: line.values,
      symbol: 'none',
      connectNulls: true,
      lineStyle: { color: line.color, width: 2 },
      itemStyle: { color: line.color },
      markLine: idx === 0
        ? {
            silent: true,
            symbol: 'none',
            animation: false,
            data: [{ yAxis: 0, lineStyle: { color: axisColor, type: 'dashed', width: 1, opacity: 0.65 }, label: { show: false } }]
          }
        : undefined
    }))
  }, true)
}

async function fetchMissingSymbols(targetSymbols = symbols.value) {
  const missing = targetSymbols.filter(sym => !seriesMap.value[sym])
  if (!missing.length) {
    await nextTick()
    drawChart()
    return
  }

  fetchController?.abort()
  fetchController = new AbortController()
  loading.value = true
  error.value = ''

  try {
    const response = await fetch(`/api/compare/history?symbols=${encodeURIComponent(missing.join(','))}`, {
      signal: fetchController.signal
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)

    const nextMap = { ...seriesMap.value }
    for (let i = 0; i < missing.length; i += 1) {
      const reqSym = missing[i]
      const entry = payload.series?.[i]
      if (entry) nextMap[reqSym] = entry
    }
    seriesMap.value = nextMap
  } catch (err) {
    if (err.name === 'AbortError') return
    error.value = err.message || '历史数据加载失败'
  } finally {
    loading.value = false
    await nextTick()
    drawChart()
  }
}

async function addSymbol(raw) {
  const sym = normalizeInput(raw ?? inputCode.value)
  inputError.value = ''
  if (!sym) return
  if (symbols.value.includes(sym)) {
    inputError.value = `${sym} 已在对比列表中`
    return
  }
  if (symbols.value.length >= 8) {
    inputError.value = '最多同时对比 8 个标的'
    return
  }
  symbols.value = [...symbols.value, sym]
  saveSymbols()
  if (raw == null) inputCode.value = ''
  await fetchMissingSymbols([sym])
}

function removeSymbol(sym) {
  if (symbols.value.length <= 1) return
  symbols.value = symbols.value.filter(s => s !== sym)
  saveSymbols()
}

function toggleFullscreen() {
  isFullscreen.value = !isFullscreen.value
  nextTick(() => chart?.resize())
}

function handleKeydown(event) {
  if (event.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  const { start, end } = computePresetRange(selectedPeriod.value)
  customStart.value = start
  customEnd.value = end
  fetchMissingSymbols()
})

watch([selectedPeriod, customStart, customEnd, useTotalReturn, () => props.theme, symbols], async () => {
  if (!loading.value) {
    await nextTick()
    drawChart()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  fetchController?.abort()
  disposeChart()
})
</script>

<template>
  <div
    class="premium-modal-backdrop"
    :class="{ 'is-fullscreen': isFullscreen }"
    role="dialog"
    aria-modal="true"
    aria-label="多标的收益对比"
    @click.self="emit('close')"
  >
    <div class="premium-modal compare-modal" :class="{ 'is-fullscreen': isFullscreen }">
      <header class="premium-modal-head">
        <div class="premium-modal-title">
          <strong>多标的收益对比</strong>
          <span>支持美股 / ETF / 指数 / A股（如 DXJ, QQQ, QLD, TQQQ, 513100）</span>
        </div>
        <div class="premium-modal-actions">
          <label class="compare-tr-toggle" title="勾选后计入历史分红再投资（Adjusted Close）">
            <input v-model="useTotalReturn" type="checkbox">
            <span>含分红复权</span>
          </label>
          <button
            class="premium-modal-action"
            type="button"
            :aria-label="isFullscreen ? '退出全屏' : '全屏显示'"
            :title="isFullscreen ? '退出全屏' : '全屏显示'"
            @click="toggleFullscreen"
          >
            <svg v-if="!isFullscreen" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
            </svg>
            <svg v-else viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5" />
            </svg>
          </button>
          <button class="premium-modal-close" type="button" aria-label="关闭" title="关闭" @click="emit('close')">×</button>
        </div>
      </header>

      <div class="compare-controls">
        <div class="compare-chips-row">
          <div class="compare-chips">
            <span
              v-for="item in activeSeriesList"
              :key="item.symbol"
              class="compare-chip"
              :class="{ 'has-error': item.error }"
              :title="item.error || item.data?.name || item.symbol"
            >
              <i class="compare-dot" :style="{ background: item.color }" />
              <b>{{ item.symbol }}</b>
              <small v-if="item.error">({{ item.error }})</small>
              <button
                v-if="symbols.length > 1"
                type="button"
                class="compare-chip-remove"
                aria-label="移除"
                @click="removeSymbol(item.symbol)"
              >×</button>
            </span>
          </div>

          <form class="compare-add-form" @submit.prevent="addSymbol()">
            <input
              v-model="inputCode"
              type="text"
              placeholder="输入代码如 SPY / SMH"
              autocomplete="off"
              spellcheck="false"
            >
            <button type="submit">+ 添加对比</button>
          </form>
        </div>

        <div class="compare-presets-row">
          <span class="compare-presets-label">快捷添加：</span>
          <button
            v-for="preset in availablePresets"
            :key="preset"
            type="button"
            class="compare-preset-btn"
            @click="addSymbol(preset)"
          >+ {{ preset }}</button>
          <span v-if="inputError" class="compare-input-error">{{ inputError }}</span>
        </div>

        <div class="compare-range-bar">
          <div class="premium-period-tabs" role="tablist" aria-label="对比时间范围">
            <button
              v-for="period in periods"
              :key="period.key"
              type="button"
              class="premium-period-btn"
              :class="{ active: selectedPeriod === period.key }"
              @click="selectPeriod(period.key)"
            >{{ period.label }}</button>
          </div>

          <div class="compare-custom-dates" :class="{ active: selectedPeriod === 'custom' }">
            <span>自定义区间</span>
            <input v-model="customStart" type="date" aria-label="开始日期" @change="onCustomDateChange">
            <em>至</em>
            <input v-model="customEnd" type="date" aria-label="结束日期" @change="onCustomDateChange">
          </div>
        </div>
      </div>

      <div class="compare-chart-wrap">
        <div v-if="loading && !computedComparison.lines.length" class="premium-state">正在加载历史走势数据…</div>
        <div v-else-if="error && !computedComparison.lines.length" class="premium-state premium-error">{{ error }}</div>
        <div v-else-if="!computedComparison.lines.length" class="premium-state">当前时间区间内暂无可用数据</div>
        <div v-else ref="chartRoot" class="premium-chart" />
      </div>

      <div v-if="computedComparison.summary.length" class="compare-table-wrap">
        <table class="compare-table">
          <thead>
            <tr>
              <th>股票代码</th>
              <th>最新/区间末价</th>
              <th>区间涨跌额</th>
              <th>区间涨跌幅</th>
              <th>区间最大回撤</th>
              <th>昨收盘</th>
              <th>有效区间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in computedComparison.summary" :key="row.symbol">
              <td class="compare-col-name">
                <i class="compare-dot" :style="{ background: row.color }" />
                <div>
                  <strong>{{ row.symbol }}</strong>
                  <span>{{ row.name }}</span>
                </div>
              </td>
              <td class="num">{{ formatPrice(row.latestPrice, row.currency) }}</td>
              <td class="num" :class="row.rangeChange == null ? 'muted' : (row.rangeChange >= 0 ? 'up' : 'down')">
                {{ formatDiff(row.rangeChange) }}
              </td>
              <td class="num strong" :class="row.rangeChangePct == null ? 'muted' : (row.rangeChangePct >= 0 ? 'up' : 'down')">
                {{ formatPct(row.rangeChangePct) }}
              </td>
              <td class="num down">{{ row.maxDrawdown == null ? '--' : formatPct(row.maxDrawdown) }}</td>
              <td class="num">{{ formatPrice(row.previousClose, row.currency) }}</td>
              <td class="num muted">{{ row.startDate }} ~ {{ row.endDate }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
