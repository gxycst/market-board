<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import {
  DataZoomComponent,
  GridComponent,
  MarkAreaComponent,
  MarkLineComponent,
  MarkPointComponent,
  TooltipComponent
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  LineChart,
  DataZoomComponent,
  GridComponent,
  TooltipComponent,
  MarkLineComponent,
  MarkAreaComponent,
  MarkPointComponent,
  CanvasRenderer
])

const props = defineProps({
  item: { type: Object, required: true },
  groupAvgPremium: { type: Number, default: null },
  theme: { type: String, default: 'dark' }
})

const emit = defineEmits(['close'])

const periods = [
  { key: 'ytd', label: '今年以来' },
  { key: '1m', label: '近1月' },
  { key: '3m', label: '近3月' },
  { key: '6m', label: '近6月' },
  { key: '1y', label: '近1年' },
  { key: '3y', label: '近3年' },
  { key: '5y', label: '近5年' },
  { key: 'all', label: '全部' }
]

const selectedPeriod = ref('6m')
const isFullscreen = ref(false)
const loading = ref(true)
const error = ref('')
const rawPoints = ref([])
const chartRoot = ref(null)
let chart = null
let resizeObserver = null
let fetchController = null
let zoomState = null

function disposeChart() {
  resizeObserver?.disconnect()
  resizeObserver = null
  chart?.dispose()
  chart = null
  zoomState = null
}

function toProviderSymbol(item) {
  if (!item?.displayCode) return ''
  const [code, exchange] = String(item.displayCode).split('.')
  if (!code || !exchange) return ''
  return `${exchange.toLowerCase()}${code}`
}

function formatPct(value, signed = true) {
  if (!Number.isFinite(value)) return '--'
  const sign = signed && value > 0 ? '+' : ''
  return `${sign}${value.toFixed(2)}%`
}

function formatPrice(value) {
  if (!Number.isFinite(value)) return '--'
  return value.toFixed(3)
}

function localDate(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function cutoffDate(periodKey) {
  if (periodKey === 'all') return ''
  const now = new Date()
  if (periodKey === 'ytd') return `${now.getFullYear()}-01-01`
  const date = new Date(now)
  if (periodKey === '1m') date.setMonth(date.getMonth() - 1)
  else if (periodKey === '3m') date.setMonth(date.getMonth() - 3)
  else if (periodKey === '6m') date.setMonth(date.getMonth() - 6)
  else if (periodKey === '1y') date.setFullYear(date.getFullYear() - 1)
  else if (periodKey === '3y') date.setFullYear(date.getFullYear() - 3)
  else date.setFullYear(date.getFullYear() - 5)
  return localDate(date)
}

const mergedPoints = computed(() => {
  const list = [...rawPoints.value]
  if (Number.isFinite(props.item?.premiumRate)) {
    const liveDate = props.item.marketTime
      ? String(props.item.marketTime).slice(0, 10)
      : localDate()
    const last = list.at(-1)
    // 当日官方净值已公布时以官方口径为准，仅在净值未出时追加基于 IOPV 的实时点。
    if (!last || liveDate > last.date) {
      list.push({
        date: liveDate,
        close: props.item.price,
        nav: props.item.iopv,
        premiumRate: props.item.premiumRate,
        live: true
      })
    }
  }
  return list
})

const filteredPoints = computed(() => {
  const cutoff = cutoffDate(selectedPeriod.value)
  const list = mergedPoints.value.filter(pt => pt.date >= cutoff)
  return list.length ? list : mergedPoints.value
})

const stats = computed(() => {
  const list = filteredPoints.value
  if (!list.length) return null
  const values = list.map(pt => pt.premiumRate).filter(Number.isFinite)
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const quantile = ratio => sorted[Math.floor((sorted.length - 1) * ratio)]
  const p30 = quantile(0.3)
  const p70 = quantile(0.7)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const current = Number.isFinite(props.item?.premiumRate)
    ? props.item.premiumRate
    : list[list.length - 1].premiumRate
  const lessOrEqual = sorted.filter(v => v <= current).length
  const percentile = Math.round(lessOrEqual / sorted.length * 100)
  let zone = 'neutral'
  let summary = `当前ETF溢折率 ${formatPct(current, false)}，超过历史 ${percentile}% 的时间，处于历史中性区间，偏离净值幅度适中。`
  if (percentile >= 70) {
    zone = 'high'
    summary = `当前ETF溢折率 ${formatPct(current, false)}，超过历史 ${percentile}% 的时间，处于高风险区，偏离净值幅度较大，存在回落风险。`
  } else if (percentile <= 30) {
    zone = 'low'
    summary = `当前ETF溢折率 ${formatPct(current, false)}，低于历史 ${100 - percentile}% 的时间，处于相对低位区，溢价压力较小。`
  }

  return {
    current,
    min,
    max,
    p30,
    p70,
    percentile,
    zone,
    summary,
    startDate: list[0].date,
    endDate: list[list.length - 1].date
  }
})

function drawChart() {
  if (!chartRoot.value || !filteredPoints.value.length || !stats.value) return
  if (!chart) {
    chart = echarts.init(chartRoot.value)
    resizeObserver = new ResizeObserver(() => chart?.resize())
    resizeObserver.observe(chartRoot.value)
  }

  const isLight = props.theme === 'light'
  const list = filteredPoints.value
  const st = stats.value
  const span = Math.max(st.max - st.min, 1)
  const yMin = Number((st.min - span * 0.14).toFixed(2))
  const yMax = Number((st.max + span * 0.14).toFixed(2))

  const axisColor = isLight ? '#64748b' : '#8aa3bf'
  const splitColor = isLight ? '#e8edf4' : '#1b2c42'
  const highArea = isLight ? 'rgba(239, 63, 77, 0.08)' : 'rgba(255, 99, 119, 0.11)'
  const lowArea = isLight ? 'rgba(19, 163, 111, 0.09)' : 'rgba(53, 219, 155, 0.11)'

  // 实时行情每 3 秒刷新会触发重绘，保留用户当前的缩放/滚动位置；切换周期时重置。
  const zoom = zoomState?.period === selectedPeriod.value
    ? zoomState
    : { period: selectedPeriod.value, start: 0, end: 100 }
  const currentZoom = chart.getOption()?.dataZoom?.[0]
  if (zoomState?.period === selectedPeriod.value && currentZoom) {
    zoom.start = currentZoom.start
    zoom.end = currentZoom.end
  }
  zoomState = zoom

  chart.setOption({
    animation: true,
    animationDuration: 260,
    grid: { left: 56, right: 24, top: 28, bottom: 72 },
    dataZoom: [
      {
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
        start: zoom.start,
        end: zoom.end
      },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        start: zoom.start,
        end: zoom.end,
        height: 24,
        bottom: 10,
        borderColor: splitColor,
        backgroundColor: isLight ? '#f8fafc' : '#0a121f',
        fillerColor: isLight ? 'rgba(37, 99, 235, 0.14)' : 'rgba(59, 130, 246, 0.22)',
        dataBackground: {
          lineStyle: { color: '#e8832a', opacity: 0.45 },
          areaStyle: { color: '#e8832a', opacity: 0.12 }
        },
        selectedDataBackground: {
          lineStyle: { color: '#e8832a', opacity: 0.9 },
          areaStyle: { color: '#e8832a', opacity: 0.22 }
        },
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
        const idx = params?.[0]?.dataIndex
        const pt = list[idx]
        if (!pt) return ''
        const navLabel = pt.live ? '参考净值 (IOPV)' : '单位净值'
        return [
          `<div style="font-weight:700;margin-bottom:4px;">${pt.date}${pt.live ? ' · 实时' : ''}</div>`,
          `<div>溢折率：<b style="color:${pt.premiumRate >= 0 ? '#ef3f4d' : '#13a36f'}">${formatPct(pt.premiumRate)}</b></div>`,
          `<div>收盘价：${formatPrice(pt.close)}</div>`,
          `<div>${navLabel}：${formatPrice(pt.nav)}</div>`
        ].join('')
      }
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: list.map(pt => pt.date),
      axisLine: { lineStyle: { color: splitColor } },
      axisTick: { show: false },
      axisLabel: {
        color: axisColor,
        fontSize: 11,
        hideOverlap: true
      }
    },
    yAxis: {
      type: 'value',
      min: yMin,
      max: yMax,
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: splitColor, type: 'dashed' } },
      axisLabel: {
        color: axisColor,
        fontSize: 11,
        formatter: value => `${value.toFixed(1)}%`
      }
    },
    series: [{
      name: '溢折率',
      type: 'line',
      data: list.map(pt => Number(pt.premiumRate.toFixed(2))),
      symbol: 'none',
      smooth: 0.1,
      lineStyle: { color: '#e8832a', width: 1.8 },
      markArea: {
        silent: true,
        data: [
          [{ yAxis: st.p70, itemStyle: { color: highArea } }, { yAxis: yMax }],
          [{ yAxis: yMin, itemStyle: { color: lowArea } }, { yAxis: st.p30 }]
        ]
      },
      markLine: {
        silent: true,
        symbol: 'none',
        animation: false,
        data: [
          {
            yAxis: st.p70,
            lineStyle: { color: '#ef4444', type: 'dashed', width: 1.2 },
            label: {
              position: 'insideStartTop',
              formatter: `70分位 ${st.p70.toFixed(2)}%`,
              color: '#ef4444',
              fontSize: 11,
              fontWeight: 600
            }
          },
          {
            yAxis: st.p30,
            lineStyle: { color: '#10b981', type: 'dashed', width: 1.2 },
            label: {
              position: 'insideStartBottom',
              formatter: `30分位 ${st.p30.toFixed(2)}%`,
              color: '#10b981',
              fontSize: 11,
              fontWeight: 600
            }
          }
        ]
      },
      markPoint: {
        symbol: 'circle',
        symbolSize: 6,
        data: [
          {
            type: 'max',
            name: '最高',
            itemStyle: { color: '#ef4444' },
            label: {
              show: true,
              position: 'top',
              formatter: p => `${Number(p.value).toFixed(2)}%`,
              color: isLight ? '#334155' : '#e2e8f0',
              fontSize: 11,
              fontWeight: 700
            }
          },
          {
            type: 'min',
            name: '最低',
            itemStyle: { color: '#10b981' },
            label: {
              show: true,
              position: 'bottom',
              formatter: p => `${Number(p.value).toFixed(2)}%`,
              color: isLight ? '#334155' : '#e2e8f0',
              fontSize: 11,
              fontWeight: 700
            }
          }
        ]
      }
    }]
  }, true)
}

async function loadHistory() {
  const symbol = toProviderSymbol(props.item)
  if (!symbol) {
    error.value = '不支持的品种代码'
    loading.value = false
    return
  }
  fetchController?.abort()
  fetchController = new AbortController()
  disposeChart()
  loading.value = true
  error.value = ''
  rawPoints.value = []
  try {
    const response = await fetch(`/api/etf/premium-history/${encodeURIComponent(symbol)}?range=all`, {
      signal: fetchController.signal
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload?.error || `HTTP ${response.status}`)
    rawPoints.value = payload.points || []
    loading.value = false
    await nextTick()
    drawChart()
  } catch (err) {
    if (err.name === 'AbortError') return
    error.value = err.message || '溢折率历史数据加载失败'
    loading.value = false
  }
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
  loadHistory()
})

watch(() => props.item?.id, () => {
  loadHistory()
})

watch([selectedPeriod, () => props.theme, () => props.item?.premiumRate], async () => {
  if (!loading.value && !error.value) {
    await nextTick()
    drawChart()
  }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  fetchController?.abort()
  resizeObserver?.disconnect()
  chart?.dispose()
})
</script>

<template>
  <div
    class="premium-modal-backdrop"
    :class="{ 'is-fullscreen': isFullscreen }"
    role="dialog"
    aria-modal="true"
    :aria-label="`${item.name} 溢折率分析`"
    @click.self="emit('close')"
  >
    <div class="premium-modal" :class="{ 'is-fullscreen': isFullscreen }">
      <header class="premium-modal-head">
        <div class="premium-modal-title">
          <strong>{{ item.name }}</strong>
          <span>{{ item.displayCode }}</span>
          <em :class="item.changePercent >= 0 ? 'up' : 'down'">
            {{ formatPrice(item.price) }} ({{ formatPct(item.changePercent) }})
          </em>
        </div>
        <div class="premium-modal-actions">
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

      <div class="premium-modal-toolbar">
        <div class="premium-summary-metrics">
          <div class="premium-metric-line">
            <span>当前溢折率</span>
            <strong :class="(stats?.current ?? item.premiumRate) >= 0 ? 'up' : 'down'">
              {{ formatPct(stats?.current ?? item.premiumRate) }}
            </strong>
            <small v-if="stats">（周期最大 {{ formatPct(stats.max) }} / 最小 {{ formatPct(stats.min) }}）</small>
          </div>
          <div v-if="Number.isFinite(groupAvgPremium)" class="premium-metric-line">
            <span>同组ETF平均溢折率</span>
            <strong :class="groupAvgPremium >= 0 ? 'up' : 'down'">{{ formatPct(groupAvgPremium) }}</strong>
          </div>
        </div>
        <div class="premium-period-tabs" role="tablist" aria-label="溢折率分析周期">
          <button
            v-for="period in periods"
            :key="period.key"
            type="button"
            class="premium-period-btn"
            :class="{ active: selectedPeriod === period.key }"
            @click="selectedPeriod = period.key"
          >{{ period.label }}</button>
        </div>
      </div>

      <div class="premium-chart-wrap">
        <div v-if="loading" class="premium-state">正在加载历史溢折率数据…</div>
        <div v-else-if="error" class="premium-state premium-error">{{ error }}</div>
        <div v-else ref="chartRoot" class="premium-chart" />
      </div>

      <footer v-if="!loading && !error && stats" class="premium-modal-foot">
        <div class="premium-legend-bar">
          <span><i class="legend-dash high" /> 70分位值 <b>{{ stats.p70.toFixed(2) }}%</b></span>
          <span><i class="legend-dash low" /> 30分位值 <b>{{ stats.p30.toFixed(2) }}%</b></span>
          <span><i class="legend-line" /> 溢折率走势（{{ stats.startDate }} ~ {{ stats.endDate }}）</span>
        </div>
        <p class="premium-insight" :class="`zone-${stats.zone}`">
          <b>解读：</b>{{ stats.summary }}
        </p>
      </footer>
    </div>
  </div>
</template>
