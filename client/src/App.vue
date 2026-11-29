<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Sparkline from './components/Sparkline.vue'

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
  topix: '东证'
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

function sortedRows(groupTitle, list) {
  const ordered = orderedRows(groupTitle, list)
  const sort = sortStates.value[groupTitle]
  if (!sort?.key) return ordered
  return [...ordered].sort((a, b) => {
    const aValue = a[sort.key]
    const bValue = b[sort.key]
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
  { title: '日本', flag: '/flags/jp.svg', headlineIds: ['nikkei-225', 'topix'] }
].map(section => ({
  ...section,
  headlineRows: section.headlineIds.map(id => rows.value.find(item => item.id === id)).filter(Boolean)
})))

const allHeadlineIds = new Set(['sp500-future', 'sp500-index', 'nasdaq-future', 'nasdaq-100-index', 'nikkei-225', 'topix'])
const groupRank = { 标普: 0, 纳指: 1, 日本: 2 }

const tableRows = computed(() => {
  const list = rows.value
    .filter(item => !allHeadlineIds.has(item.id))
    .sort((a, b) => (groupRank[a.marketGroup] ?? 9) - (groupRank[b.marketGroup] ?? 9))
  return sortedRows('all', list)
})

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
        <div v-for="section in headlineSections" :key="section.title" class="headline-cluster">
          <div v-if="section.title !== '日本'" class="country-title" :title="section.title">
            <span class="country-label">{{ section.title }}</span>
          </div>
          <div v-for="item in section.headlineRows" :key="item.id" class="headline-quote">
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
            <div v-if="Number.isFinite(item.drawdownFrom52wHigh)" class="headline-metric">
              <span>距52周最高</span>
              <strong :class="item.drawdownFrom52wHigh >= 0 ? 'up' : 'down'">{{ formatPercent(item.drawdownFrom52wHigh) }}</strong>
            </div>
          </div>
        </div>
        <div class="header-actions">
          <div class="headline-metric headline-primary header-modified">
            <span>美东时间</span>
            <strong>{{ usEasternTime }}</strong>
          </div>
          <div class="headline-metric header-modified">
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
          <div class="table-head row-grid premium-grid">
            <span>名称 / 代码</span><span class="head-center">分时</span><span>最新价</span>
            <button class="sort-head" type="button" @click="toggleSort('all', 'premiumRate')">溢价率 <i>{{ sortMark('all', 'premiumRate') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'changePercent')">涨跌幅 <i>{{ sortMark('all', 'changePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'oneWeekChangePercent')">近一周 <i>{{ sortMark('all', 'oneWeekChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'oneMonthChangePercent')">近一月 <i>{{ sortMark('all', 'oneMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'twoMonthChangePercent')">近二月 <i>{{ sortMark('all', 'twoMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'threeMonthChangePercent')">近三月 <i>{{ sortMark('all', 'threeMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'sixMonthChangePercent')">近半年 <i>{{ sortMark('all', 'sixMonthChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'drawdownFrom52wHigh')">距52周高 <i>{{ sortMark('all', 'drawdownFrom52wHigh') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'ytdChangePercent')">年初至今 <i>{{ sortMark('all', 'ytdChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'oneYearChangePercent')">近一年 <i>{{ sortMark('all', 'oneYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'twoYearChangePercent')">近两年 <i>{{ sortMark('all', 'twoYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'threeYearChangePercent')">近三年 <i>{{ sortMark('all', 'threeYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'fiveYearChangePercent')">近五年 <i>{{ sortMark('all', 'fiveYearChangePercent') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'high52w')">52周高 <i>{{ sortMark('all', 'high52w') }}</i></button>
            <button class="sort-head" type="button" @click="toggleSort('all', 'low52w')">52周低 <i>{{ sortMark('all', 'low52w') }}</i></button>
          </div>
          <article v-for="item in tableRows" :key="item.id" class="quote-row row-grid sortable-row premium-grid" :class="{ dragging: draggingId === item.id, suspended: item.status === 'suspended' }" :data-quote-id="item.id" data-group="all" @pointerdown="startLongPress($event, 'all', item.id)">
            <div class="identity">
              <strong>{{ item.name }}</strong>
              <span>{{ item.displayCode }} <em v-if="item.status === 'suspended'" class="suspended-badge">停牌</em></span>
              <button v-if="item.custom" class="remove" type="button" aria-label="删除自选" @click="removeStock(item.id.replace('custom-', ''))">×</button>
            </div>
            <Sparkline :values="histories[item.id] || []" :positive="item.changePercent >= 0" />
            <div class="price" :class="item.changePercent >= 0 ? 'up' : 'down'">{{ formatPrice(item.price) }}</div>
            <div class="premium" :class="item.premiumRate == null ? 'muted' : (item.premiumRate >= 0 ? 'up' : 'down')" :title="Number.isFinite(item.iopv) ? `参考值 ${formatPrice(item.iopv)}` : ''">{{ formatPercent(item.premiumRate) }}</div>
            <div class="change" :class="item.changePercent == null ? 'muted' : (item.changePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.changePercent) }}</div>
            <div class="one-week" :class="item.oneWeekChangePercent == null ? 'muted' : (item.oneWeekChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneWeekChangePercent) }}</div>
            <div class="one-month" :class="item.oneMonthChangePercent == null ? 'muted' : (item.oneMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneMonthChangePercent) }}</div>
            <div class="two-month" :class="item.twoMonthChangePercent == null ? 'muted' : (item.twoMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.twoMonthChangePercent) }}</div>
            <div class="three-month" :class="item.threeMonthChangePercent == null ? 'muted' : (item.threeMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.threeMonthChangePercent) }}</div>
            <div class="six-month" :class="item.sixMonthChangePercent == null ? 'muted' : (item.sixMonthChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.sixMonthChangePercent) }}</div>
            <div class="drawdown-52w" :class="item.drawdownFrom52wHigh == null ? 'muted' : (item.drawdownFrom52wHigh >= 0 ? 'up' : 'down')">{{ formatPercent(item.drawdownFrom52wHigh) }}</div>
            <div class="ytd" :class="item.ytdChangePercent == null ? 'muted' : (item.ytdChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.ytdChangePercent) }}</div>
            <div class="one-year" :class="item.oneYearChangePercent == null ? 'muted' : (item.oneYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.oneYearChangePercent) }}</div>
            <div class="two-year" :class="item.twoYearChangePercent == null ? 'muted' : (item.twoYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.twoYearChangePercent) }}</div>
            <div class="three-year" :class="item.threeYearChangePercent == null ? 'muted' : (item.threeYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.threeYearChangePercent) }}</div>
            <div class="five-year" :class="item.fiveYearChangePercent == null ? 'muted' : (item.fiveYearChangePercent >= 0 ? 'up' : 'down')">{{ formatPercent(item.fiveYearChangePercent) }}</div>
            <div class="high-52w">{{ formatPrice(item.high52w) }}</div>
            <div class="low-52w">{{ formatPrice(item.low52w) }}</div>
          </article>
        </div>
      </section>
    </div>

  </main>
</template>
