<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Sparkline from './components/Sparkline.vue'
import PremiumAnalysisModal from './components/PremiumAnalysisModal.vue'
import CompareModal from './components/CompareModal.vue'

const rows = ref([])
const histories = ref({})
const loading = ref(true)
const error = ref('')
const lastUpdated = ref(null)
const latency = ref(null)
const stockCode = ref('')
const addError = ref('')
const customSymbols = ref([])
const savedOrders = ref({})
const sortStates = ref({})
const draggingId = ref('')
const theme = ref('dark')
const activeTab = ref('标普')
const analysisItemId = ref('')
const showCompareModal = ref(false)
const tabOptions = ['标普', '纳指', '日本', '中国']
const now = ref(new Date())
const lastModifiedDate = __BUILD_DATE__
const lastModifiedMonthDay = String(lastModifiedDate).slice(5)
let timer
let historyTimer
let clockTimer
let controller
let longPress = null
const historyReady = new Set()
const headlineNames = {
  'sp500-index': '指数',
  'sp500-future': '期货',
  'nasdaq-100-index': '指数',
  'nasdaq-future': '期货',
  'nikkei-225': '日经225',
  topix: '东证',
  'sse-composite': '上证',
  'star-50': '科创50',
  'chinext-index': '创业板指'
}

function orderedRows(groupTitle, list) {
  const order = savedOrders.value[groupTitle] || []
  const positions = new Map(order.map((id, index) => [id, index]))
  return [...list].sort((a, b) => {
    const aPosition = positions.has(a.id) ? positions.get(a.id) : Number.MAX_SAFE_INTEGER
    const bPosition = positions.has(b.id) ? positions.get(b.id) : Number.MAX_SAFE_INTEGER
    return aPosition - bPosition
  })
}

const tierRules = {
  low: [
    { level: 1, threshold: -5, allocation: '10%', note: '轻仓试探' },
    { level: 2, threshold: -10, allocation: '10%', note: '标准调整' },
    { level: 3, threshold: -15, allocation: '20%', note: '熊市发力' },
    { level: 4, threshold: -20, allocation: '30%', note: '恐慌重仓' },
    { level: 5, threshold: -28, allocation: '30%', note: '极端兜底' }
  ],
  medium: [
    { level: 1, threshold: -6, allocation: '10%', note: '轻仓试探' },
    { level: 2, threshold: -12, allocation: '10%', note: '标准调整' },
    { level: 3, threshold: -18, allocation: '20%', note: '熊市发力' },
    { level: 4, threshold: -24, allocation: '30%', note: '恐慌重仓' },
    { level: 5, threshold: -30, allocation: '30%', note: '极端兜底' }
  ],
  high: [
    { level: 1, threshold: -10, allocation: '10%', note: '轻仓试探' },
    { level: 2, threshold: -15, allocation: '10%', note: '标准调整' },
    { level: 3, threshold: -20, allocation: '20%', note: '熊市发力' },
    { level: 4, threshold: -28, allocation: '30%', note: '恐慌重仓' },
    { level: 5, threshold: -35, allocation: '30%', note: '极端兜底' }
  ]
}

const tierLegendGroups = [
  { key: 'low', label: '标普（低波）', tabs: ['标普'], rules: tierRules.low },
  { key: 'medium', label: '东证 TOPIX（中低波）', tabs: ['日本'], rules: tierRules.medium },
  { key: 'high', label: '纳指 / 日经（高波）', tabs: ['纳指', '日本'], rules: tierRules.high }
]

function getTierRuleSet(item) {
  if (item.marketGroup === '标普') return tierRules.low
  if (item.id === 'topix' || item.id === 'japan-topix-etf-csop') return tierRules.medium
  return tierRules.high
}

function getTriggerTier(item) {
  if (item?.marketGroup === '中国') return { level: 0, label: '--', tooltip: '' }
  const drawdown = item?.drawdownFrom52wHigh
  if (!Number.isFinite(drawdown)) return { level: 0, label: '--', tooltip: '' }
  const rules = getTierRuleSet(item)
  let matched = null
  for (const rule of rules) {
    if (drawdown <= rule.threshold) matched = rule
  }
  if (!matched) {
    const first = rules[0]
    return {
      level: 0,
      label: '--',
      tooltip: `未触发 · 1档阈值 ${first.threshold}%（还差 ${Math.abs(first.threshold - drawdown).toFixed(2)}%）`
    }
  }
  const next = rules.find(rule => rule.level === matched.level + 1)
  const nextHint = next ? ` · 下一档 ${next.level}档(${next.threshold}%)` : ' · 已达最高档'
  return {
    level: matched.level,
    label: `${matched.level}档`,
    tooltip: `已触发 ${matched.level}档(${matched.threshold}%) · 建议仓位 ${matched.allocation}${nextHint}`
  }
}

function sortedRows(groupTitle, list) {
  const ordered = orderedRows(groupTitle, list)
  const sort = sortStates.value[groupTitle]
  if (!sort?.key) return ordered
  return [...ordered].sort((a, b) => {
    const aValue = sort.key === 'triggerTier' ? getTriggerTier(a).level : a[sort.key]
    const bValue = sort.key === 'triggerTier' ? getTriggerTier(b).level : b[sort.key]
    if (!Number.isFinite(aValue)) return 1
    if (!Number.isFinite(bValue)) return -1
    return (aValue - bValue) * (sort.direction === 'asc' ? 1 : -1)
  })
}

function toggleSort(group, key) {
  const current = sortStates.value[group]
  sortStates.value = {
    ...sortStates.value,
    [group]: current?.key === key
      ? { key, direction: current.direction === 'desc' ? 'asc' : 'desc' }
      : { key, direction: 'desc' }
  }
}

function sortMark(group, key) {
  const state = sortStates.value[group]
  if (state?.key !== key) return '↕'
  return state.direction === 'desc' ? '↓' : '↑'
}

const headlineSections = computed(() => [
  { title: '标普', flag: '/flags/us.svg', headlineIds: ['sp500-future', 'sp500-index'] },
  { title: '纳指', flag: '/flags/us.svg', headlineIds: ['nasdaq-future', 'nasdaq-100-index'] },
  { title: '日本', flag: '/flags/jp.svg', headlineIds: ['nikkei-225', 'topix'] },
  { title: '中国', flag: '/flags/cn.svg', headlineIds: ['sse-composite', 'star-50', 'chinext-index'] }
].map(section => ({
  ...section,
  headlineRows: section.headlineIds.map(id => rows.value.find(item => item.id === id)).filter(Boolean)
})))

const allHeadlineIds = new Set(['sp500-future', 'sp500-index', 'nasdaq-future', 'nasdaq-100-index', 'nikkei-225', 'topix', 'sse-composite', 'chinext-index'])

const activeHeadlineSection = computed(() =>
  headlineSections.value.find(section => section.title === activeTab.value) || headlineSections.value[0]
)

const tableRows = computed(() => {
  const list = rows.value.filter(item => !allHeadlineIds.has(item.id) && item.marketGroup === activeTab.value)
  return sortedRows(activeTab.value, list)
})

function selectTab(tab) {
  activeTab.value = tab
  localStorage.setItem('market-board-active-tab', tab)
}

const analysisItem = computed(() => rows.value.find(item => item.id === analysisItemId.value) || null)

const activeGroupAvgPremium = computed(() => {
  const target = analysisItem.value
  if (!target) return null
  const peers = rows.value.filter(
    item => item.marketGroup === target.marketGroup && item.assetType === 'stock-cn' && Number.isFinite(item.premiumRate)
  )
  if (!peers.length) return null
  return peers.reduce((sum, item) => sum + item.premiumRate, 0) / peers.length
})

function openPremiumAnalysis(item) {
  if (!Number.isFinite(item?.premiumRate)) return
  analysisItemId.value = item.id
}

const clock = computed(() => lastUpdated.value
  ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(lastUpdated.value)
  : '--:--:--')

const usEasternTime = computed(() =>
  new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(now.value)
)

function formatPrice(value) {
  if (!Number.isFinite(value)) return '--'
  if (value >= 100000) return value.toLocaleString('zh-CN', { maximumFractionDigits: 0 })
  if (value >= 1000) return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
}

function formatPercent(value) {
  if (!Number.isFinite(value)) return '--'
  return `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function applyTheme(value) {
  theme.value = value
  document.documentElement.style.colorScheme = value
}

function toggleTheme() {
  const nextTheme = theme.value === 'dark' ? 'light' : 'dark'
  applyTheme(nextTheme)
  localStorage.setItem('market-board-theme', nextTheme)
}

async function fetchQuotes() {
  controller?.abort()
  controller = new AbortController()
  const started = performance.now()
  try {
    const query = customSymbols.value.length ? `?symbols=${encodeURIComponent(customSymbols.value.join(','))}` : ''
    const response = await fetch(`/api/quotes${query}`, { signal: controller.signal, cache: 'no-store' })
    if (!response.ok) throw new Error(`行情服务返回 ${response.status}`)
    const payload = await response.json()
    rows.value = payload.data
    for (const item of payload.data) {
      if (!Number.isFinite(item.price)) continue
      const values = histories.value[item.id] || []
      histories.value[item.id] = historyReady.has(item.id) && values.length > 1
        ? [...values.slice(0, -1), item.price]
        : [...values.slice(-89), item.price]
    }
    lastUpdated.value = new Date()
    latency.value = Math.round(performance.now() - started)
    error.value = payload.errors?.length ? `部分行情暂不可用：${payload.errors.join('；')}` : ''
  } catch (err) {
    if (err.name !== 'AbortError') error.value = `刷新失败：${err.message}`
  } finally {
    loading.value = false
  }
}

async function fetchIntraday() {
  try {
    const query = customSymbols.value.length ? `?symbols=${encodeURIComponent(customSymbols.value.join(','))}` : ''
    const response = await fetch(`/api/intraday${query}`)
    if (!response.ok) return
    const payload = await response.json()
    for (const [id, values] of Object.entries(payload.data || {})) {
      if (values.length >= 5) {
        histories.value[id] = values
        historyReady.add(id)
      }
    }
  } catch { /* 实时价格仍可继续使用 */ }
}

function normalizeAStock(value) {
  const digits = value.trim().replace(/\D/g, '')
  if (!/^\d{6}$/.test(digits)) return null
  if (digits.startsWith('6')) return `sh${digits}`
  if (digits.startsWith('0') || digits.startsWith('3')) return `sz${digits}`
  if (digits.startsWith('4') || digits.startsWith('8')) return `bj${digits}`
  return null
}

async function addStock() {
  const symbol = normalizeAStock(stockCode.value)
  if (!symbol) { addError.value = '请输入有效的 6 位 A 股代码'; return }
  if (customSymbols.value.includes(symbol)) { addError.value = '这只股票已经添加'; return }
  customSymbols.value = [...customSymbols.value, symbol]
  localStorage.setItem('market-board-cn-symbols', JSON.stringify(customSymbols.value))
  stockCode.value = ''
  addError.value = ''
  await Promise.all([fetchQuotes(), fetchIntraday()])
  const added = rows.value.find(item => item.id === `custom-${symbol}`)
  if (!added || added.status !== 'ok') {
    removeStock(symbol)
    addError.value = '没有查到这个代码，请检查后重试'
  }
}

function removeStock(symbol) {
  customSymbols.value = customSymbols.value.filter(item => item !== symbol)
  localStorage.setItem('market-board-cn-symbols', JSON.stringify(customSymbols.value))
  rows.value = rows.value.filter(item => item.id !== `custom-${symbol}`)
}

function stopLongPress() {
  if (!longPress) return
  clearTimeout(longPress.timer)
  window.removeEventListener('pointermove', handlePointerMove)
  window.removeEventListener('pointerup', stopLongPress)
  window.removeEventListener('pointercancel', stopLongPress)
  draggingId.value = ''
  longPress = null
}

function handlePointerMove(event) {
  if (!longPress) return
  if (!longPress.active) {
    if (Math.hypot(event.clientX - longPress.startX, event.clientY - longPress.startY) > 7) stopLongPress()
    return
  }
  event.preventDefault()
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-quote-id]')
  if (!target || target.dataset.group !== longPress.group || target.dataset.quoteId === longPress.id) return
  const ids = tableRows.value.map(item => item.id)
  const from = ids.indexOf(longPress.id)
  const to = ids.indexOf(target.dataset.quoteId)
  if (from < 0 || to < 0) return
  ids.splice(to, 0, ids.splice(from, 1)[0])
  savedOrders.value = { ...savedOrders.value, [longPress.group]: ids }
  localStorage.setItem('market-board-orders', JSON.stringify(savedOrders.value))
}

function startLongPress(event, group, id) {
  if (event.button !== 0) return
  stopLongPress()
  longPress = {
    id,
    group,
    startX: event.clientX,
    startY: event.clientY,
    active: false,
    timer: window.setTimeout(() => {
      if (!longPress) return
      longPress.active = true
      draggingId.value = id
    }, 350)
  }
  window.addEventListener('pointermove', handlePointerMove, { passive: false })
  window.addEventListener('pointerup', stopLongPress, { once: true })
  window.addEventListener('pointercancel', stopLongPress, { once: true })
}

onMounted(async () => {
  applyTheme(localStorage.getItem('market-board-theme') === 'light' ? 'light' : 'dark')
  const savedTab = localStorage.getItem('market-board-active-tab')
  if (tabOptions.includes(savedTab)) activeTab.value = savedTab
  try { customSymbols.value = JSON.parse(localStorage.getItem('market-board-cn-symbols') || '[]') } catch { customSymbols.value = [] }
  try { savedOrders.value = JSON.parse(localStorage.getItem('market-board-orders') || '{}') } catch { savedOrders.value = {} }
  await Promise.all([fetchQuotes(), fetchIntraday()])
  timer = window.setInterval(fetchQuotes, 3000)
  historyTimer = window.setInterval(fetchIntraday, 5 * 60 * 1000)
  clockTimer = window.setInterval(() => { now.value = new Date() }, 1000)
})
onBeforeUnmount(() => { clearInterval(timer); clearInterval(historyTimer); clearInterval(clockTimer); controller?.abort(); stopLongPress() })
</script>

<template>
  <main class="shell" :class="`theme-${theme}`">
    <div v-if="error" class="notice">{{ error }}</div>
    <div v-if="loading" class="loading">正在连接真实行情源…</div>

    <div class="dashboard-grid">
      <header class="top-headline-bar">
        <nav class="market-tabs" role="tablist" aria-label="市场分类">
          <button
            v-for="tab in tabOptions"
            :key="tab"
            class="market-tab"
            :class="{ active: activeTab === tab }"
            type="button"
            role="tab"
            :aria-selected="activeTab === tab"
            @click="selectTab(tab)"
          >{{ tab }}</button>
        </nav>

        <div v-if="activeHeadlineSection" class="headline-cluster">
          <div v-for="item in activeHeadlineSection.headlineRows" :key="item.id" class="headline-quote">
            <div class="headline-metric headline-primary">
              <div class="headline-top">
                <span>{{ headlineNames[item.id] || item.name }}</span>
                <em :class="item.changePercent >= 0 ? 'up' : 'down'">{{ formatPercent(item.changePercent) }}</em>
              </div>
              <strong :class="item.changePercent >= 0 ? 'up' : 'down'">{{ formatPrice(item.price) }}</strong>
            </div>
            <div v-if="Number.isFinite(item.high52w)" class="headline-metric">
              <span>52周最高</span>
              <strong>{{ formatPrice(item.high52w) }}</strong>
            </div>
            <div v-if="Number.isFinite(item.drawdownFrom52wHigh)" class="headline-metric" :title="getTriggerTier(item).tooltip">
              <div class="headline-top">
                <span>距52周最高</span>
                <b v-if="getTriggerTier(item).level > 0" class="tier-pill" :class="`tier-${getTriggerTier(item).level}`">{{ getTriggerTier(item).label }}</b>
              </div>
              <strong :class="item.drawdownFrom52wHigh >= 0 ? 'up' : 'down'">{{ formatPercent(item.drawdownFrom52wHigh) }}</strong>
            </div>
            <div v-if="Number.isFinite(item.low52w)" class="headline-metric">
              <span>52周最低</span>
              <strong>{{ formatPrice(item.low52w) }}</strong>
            </div>
          </div>
        </div>
        <div class="header-actions">
          <button
            class="compare-launch-btn"
            type="button"
            title="打开多标的收益对比（支持 2年 / 3年 / 自定义时间）"
            @click="showCompareModal = true"
          >收益对比</button>
          <div v-if="activeTab !== '中国'" class="headline-metric headline-primary header-modified">
            <span>美东时间</span>
            <strong>{{ usEasternTime }}</strong>
          </div>
          <div v-if="activeTab !== '中国'" class="headline-metric header-modified">
            <span>修改时间</span>
            <strong>{{ lastModifiedMonthDay }}</strong>
          </div>
          <button class="theme-toggle" type="button" :aria-label="theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'" :title="theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'" @click="toggleTheme">
            <span aria-hidden="true">{{ theme === 'dark' ? '☀' : '☾' }}</span>
          </button>
        </div>
      </header>

      <section class="market-group">
        <div class="table-card">
          <div class="table-head row-grid premium-grid" :class="{ 'no-tier-grid': activeTab === '中国' }">
            <span>名称 / 代码</span><span class="head-center">分时</span><span>最新价</span>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'premiumRate')">溢价率 <i>{{ sortMark(activeTab, 'premiumRate') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'changePercent')">涨跌幅 <i>{{ sortMark(activeTab, 'changePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'oneWeekChangePercent')">近一周 <i>{{ sortMark(activeTab, 'oneWeekChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'oneMonthChangePercent')">近一月 <i>{{ sortMark(activeTab, 'oneMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'twoMonthChangePercent')">近二月 <i>{{ sortMark(activeTab, 'twoMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'threeMonthChangePercent')">近三月 <i>{{ sortMark(activeTab, 'threeMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'sixMonthChangePercent')">近半年 <i>{{ sortMark(activeTab, 'sixMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'drawdownFrom52wHigh')">距52周高 <i>{{ sortMark(activeTab, 'drawdownFrom52wHigh') }}</i></button>
            <button v-if="activeTab !== '中国'" class="sort-head" type="button" @click="toggleSort(activeTab, 'triggerTier')">档位 <i>{{ sortMark(activeTab, 'triggerTier') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'ytdChangePercent')">年初至今 <i>{{ sortMark(activeTab, 'ytdChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'oneYearChangePercent')">近一年 <i>{{ sortMark(activeTab, 'oneYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'twoYearChangePercent')">近两年 <i>{{ sortMark(activeTab, 'twoYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'threeYearChangePercent')">近三年 <i>{{ sortMark(activeTab, 'threeYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'fiveYearChangePercent')">近五年 <i>{{ sortMark(activeTab, 'fiveYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'high52w')">52周高 <i>{{ sortMark(activeTab, 'high52w') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort(activeTab, 'low52w')">52周低 <i>{{ sortMark(activeTab, 'low52w') }}</i></button>
          </div>
          <article v-for="item in tableRows" :key="item.id" class="quote-row row-grid sortable-row premium-grid" :class="{ dragging: draggingId === item.id, suspended: item.status === 'suspended', 'no-tier-grid': activeTab === '中国' }" :data-quote-id="item.id" :data-group="activeTab" @pointerdown="startLongPress($event, activeTab, item.id)">
            <div class="identity">
              <strong>{{ item.name }}</strong>
              <span>{{ item.displayCode }} <em v-if="item.status === 'suspended'" class="suspended-badge">停牌</em></span>
              <button v-if="item.custom" class="remove" type="button" aria-label="删除自选" @click="removeStock(item.id.replace('custom-', ''))">×</button>
            </div>
            <Sparkline :values="histories[item.id] || []" :positive="item.changePercent >= 0" />
            <div class="price" :class="item.changePercent >= 0 ? 'up' : 'down'">{{ formatPrice(item.price) }}</div>
            <div
              class="premium"
              :class="[item.premiumRate == null ? 'muted' : (item.premiumRate >= 0 ? 'up' : 'down'), { 'premium-clickable': item.premiumRate != null }]"
              :title="item.premiumRate != null ? `${Number.isFinite(item.iopv) ? `参考值 ${formatPrice(item.iopv)} · ` : ''}点击查看溢折率分析` : ''"
              @pointerdown.stop
              @click.stop="openPremiumAnalysis(item)"
            >{{ formatPercent(item.premiumRate) }}</div>
            <div class="change" :class="item.changePercent == null ? 'muted' : (item.changePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.changePercent) }}</div>
            <div class="one-week" :class="item.oneWeekChangePercent == null ? 'muted' : (item.oneWeekChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneWeekChangePercent) }}</div>
            <div class="one-month" :class="item.oneMonthChangePercent == null ? 'muted' : (item.oneMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneMonthChangePercent) }}</div>
            <div class="two-month" :class="item.twoMonthChangePercent == null ? 'muted' : (item.twoMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.twoMonthChangePercent) }}</div>
            <div class="three-month" :class="item.threeMonthChangePercent == null ? 'muted' : (item.threeMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.threeMonthChangePercent) }}</div>
            <div class="six-month" :class="item.sixMonthChangePercent == null ? 'muted' : (item.sixMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.sixMonthChangePercent) }}</div>
            <div class="drawdown-52w" :class="item.drawdownFrom52wHigh == null ? 'muted' : (item.drawdownFrom52wHigh >= 0 ? 'up' : 'down')">{{ formatPercent(item.drawdownFrom52wHigh) }}</div>
            <div v-if="activeTab !== '中国'" class="trigger-tier" :title="getTriggerTier(item).tooltip">
              <span v-if="getTriggerTier(item).level > 0" class="tier-pill" :class="`tier-${getTriggerTier(item).level}`">{{ getTriggerTier(item).label }}</span>
              <span v-else class="muted">--</span>
            </div>
            <div class="ytd" :class="item.ytdChangePercent == null ? 'muted' : (item.ytdChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.ytdChangePercent) }}</div>
            <div class="one-year" :class="item.oneYearChangePercent == null ? 'muted' : (item.oneYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneYearChangePercent) }}</div>
            <div class="two-year" :class="item.twoYearChangePercent == null ? 'muted' : (item.twoYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.twoYearChangePercent) }}</div>
            <div class="three-year" :class="item.threeYearChangePercent == null ? 'muted' : (item.threeYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.threeYearChangePercent) }}</div>
            <div class="five-year" :class="item.fiveYearChangePercent == null ? 'muted' : (item.fiveYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.fiveYearChangePercent) }}</div>
            <div class="high-52w">{{ formatPrice(item.high52w) }}</div>
            <div class="low-52w">{{ formatPrice(item.low52w) }}</div>
          </article>
        </div>

        <section v-if="activeTab !== '中国'" class="tier-legend" aria-label="左侧档位规则说明">
          <div class="tier-legend-head">
            <strong>左侧回撤档位说明</strong>
            <span>按各标的「距52周最高」触发 · 10 份资金金字塔加码（1 + 1 + 2 + 3 + 3），单档触发后锁死，跌至下一档再补</span>
          </div>
          <div class="tier-legend-rows">
            <div v-for="group in tierLegendGroups" :key="group.key" class="tier-legend-row" :class="{ current: group.tabs.includes(activeTab) }">
              <div class="tier-legend-label">
                <strong>{{ group.label }}</strong>
                <em v-if="group.tabs.includes(activeTab)">当前适用</em>
              </div>
              <div class="tier-legend-items">
                <div v-for="rule in group.rules" :key="rule.level" class="tier-legend-item">
                  <span class="tier-pill" :class="`tier-${rule.level}`">{{ rule.level }}档</span>
                  <b>{{ rule.threshold }}%</b>
                  <small>买 {{ rule.allocation }} · {{ rule.note }}</small>
                </div>
              </div>
            </div>
          </div>
        </section>
      </section>
    </div>

    <PremiumAnalysisModal
      v-if="analysisItem"
      :item="analysisItem"
      :group-avg-premium="activeGroupAvgPremium"
      :theme="theme"
      @close="analysisItemId = ''"
    />

    <CompareModal
      v-if="showCompareModal"
      :theme="theme"
      @close="showCompareModal = false"
    />
  </main>
</template>
