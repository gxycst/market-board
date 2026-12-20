const cache = new Map()
const pending = new Map()
const CACHE_MS = 6 * 60 * 60 * 1000
const RETRY_COOLDOWN_MS = 5 * 1000

function toEastmoneySecid(symbol) {
  const market = symbol.startsWith('sh') ? '1' : '0'
  return `${market}.${symbol.slice(2)}`
}

async function fetchTencentDailyCloses(symbol, minDate = '2010-01-01') {
  const startYear = Math.max(2005, Number(String(minDate).slice(0, 4)) || 2010)
  const currentYear = new Date().getFullYear()
  const ranges = []
  for (let y = startYear; y <= currentYear; y += 6) {
    const endYear = Math.min(currentYear + 1, y + 5)
    ranges.push([`${y}-01-01`, `${endYear}-12-31`])
  }
  const chunks = await Promise.all(ranges.map(async ([start, end]) => {
    const response = await fetch(
      `https://proxy.finance.qq.com/ifzqgtimg/appstock/app/kline/kline?param=${symbol},day,${start},${end},2000`,
      {
        headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
        signal: AbortSignal.timeout(6000)
      }
    )
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = await response.json()
    return payload?.data?.[symbol]?.day || []
  }))
  const byDate = new Map()
  for (const rows of chunks) {
    for (const row of rows) {
      const date = String(row?.[0] || '')
      const close = Number(row?.[2])
      if (date && Number.isFinite(close) && close > 0) byDate.set(date, close)
    }
  }
  return [...byDate.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, close]) => ({ date, close }))
}

async function fetchEastmoneyDailyCloses(symbol) {
  const secid = toEastmoneySecid(symbol)
  const response = await fetch(
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3&fields2=f51,f53&klt=101&fqt=0&end=20500101&lmt=10000`,
    {
      headers: { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
      signal: AbortSignal.timeout(5000)
    }
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const lines = payload?.data?.klines || []
  return lines
    .map(line => {
      const [date, close] = String(line).split(',')
      return { date: String(date || ''), close: Number(close) }
    })
    .filter(item => item.date && Number.isFinite(item.close) && item.close > 0)
}

async function fetchUnadjustedDailyCloses(symbol, minDate) {
  try {
    const closes = await fetchTencentDailyCloses(symbol, minDate)
    if (closes.length) return closes
  } catch {
    // 腾讯未复权日线异常时回退东方财富
  }
  return fetchEastmoneyDailyCloses(symbol)
}

async function fetchEastmoneyNavMap(code) {
  const response = await fetch(`https://fund.eastmoney.com/pingzhongdata/${code}.js`, {
    headers: { Referer: 'https://fund.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
    signal: AbortSignal.timeout(8000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const text = await response.text()
  const match = text.match(/Data_netWorthTrend\s*=\s*(\[[\s\S]*?\]);/)
  if (!match) throw new Error('未找到基金历史净值数据')
  const rows = JSON.parse(match[1])
  const navMap = new Map()
  for (const row of rows) {
    const ts = Number(row?.x)
    const nav = Number(row?.y)
    if (!Number.isFinite(ts) || !Number.isFinite(nav) || nav <= 0) continue
    const date = new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10)
    navMap.set(date, nav)
  }
  return navMap
}

async function fetchSinaNavMap(code) {
  const response = await fetch(
    `https://stock.finance.sina.com.cn/fundInfo/api/openapi.php/CaihuiFundInfoService.getNav?symbol=${code}&page=1&num=5000`,
    {
      headers: { Referer: 'https://finance.sina.com.cn/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
      signal: AbortSignal.timeout(8000)
    }
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const rows = payload?.result?.data?.data || []
  const navMap = new Map()
  for (const row of rows) {
    const date = String(row?.fbrq || '').slice(0, 10)
    const nav = Number(row?.jjjz)
    if (date && Number.isFinite(nav) && nav > 0) navMap.set(date, nav)
  }
  if (!navMap.size) throw new Error('未找到基金历史净值数据')
  return navMap
}

async function fetchFundNavMap(code) {
  try {
    const navMap = await fetchEastmoneyNavMap(code)
    if (navMap.size) return navMap
  } catch {
    // 天天基金静态脚本异常时回退新浪基金净值接口
  }
  return fetchSinaNavMap(code)
}

export function removeSplitGlitches(points) {
  // 份额拆分/折算日，交易所价格与基金净值常在不同日期完成折算，会产生单日 +200%/-75% 的假尖峰。
  // 只剔除「与前后两天都剧烈偏离、但前后两天彼此接近」的孤立点，不影响真实的持续性高溢价。
  const SPIKE = 40
  const NEIGHBOR_GAP = 15
  const last = points.length - 1
  const spike = points.map((point, index) => {
    if (index === 0 || index === last) return false
    const prev = points[index - 1].premiumRate
    const next = points[index + 1].premiumRate
    const value = point.premiumRate
    return Math.abs(value - prev) > SPIKE &&
      Math.abs(value - next) > SPIKE &&
      Math.abs(prev - next) < NEIGHBOR_GAP
  })
  // 首尾点只有一个邻居：仅当该邻居本身正常、且偏离极大时才剔除
  const edge = (index, neighborIndex) =>
    points[neighborIndex] && !spike[neighborIndex] &&
    Math.abs(points[index].premiumRate - points[neighborIndex].premiumRate) > SPIKE * 2
  if (last >= 1) {
    spike[0] = edge(0, 1)
    spike[last] = edge(last, last - 1)
  }
  return points.filter((_, index) => !spike[index])
}

export async function getPremiumHistory(rawSymbol) {
  const symbol = String(rawSymbol || '').trim().toLowerCase()
  if (!/^(sh|sz)\d{6}$/.test(symbol)) {
    throw new Error('无效的 ETF 代码')
  }

  const cached = cache.get(symbol)
  if (cached) {
    const ttl = cached.ok ? CACHE_MS : RETRY_COOLDOWN_MS
    if (Date.now() - cached.time < ttl) {
      if (!cached.ok) throw new Error(cached.error)
      return cached.value
    }
  }
  if (pending.has(symbol)) return pending.get(symbol)

  const task = (async () => {
    const code = symbol.slice(2)
    const navMap = await fetchFundNavMap(code)
    let minDate = '9999-99-99'
    for (const date of navMap.keys()) {
      if (date < minDate) minDate = date
    }
    const closes = await fetchUnadjustedDailyCloses(symbol, minDate)
    const points = []
    for (const item of closes) {
      const nav = navMap.get(item.date)
      if (!Number.isFinite(nav) || nav <= 0) continue
      const premiumRate = Number(((item.close - nav) / nav * 100).toFixed(4))
      points.push({
        date: item.date,
        close: item.close,
        nav,
        premiumRate
      })
    }
    const cleaned = removeSplitGlitches(points)
    if (!cleaned.length) throw new Error('暂无该品种的历史溢折率数据')
    const value = { symbol, points: cleaned }
    cache.set(symbol, { time: Date.now(), ok: true, value })
    return value
  })().catch(error => {
    cache.set(symbol, { time: Date.now(), ok: false, error: error.message || '溢折率数据加载失败' })
    throw error
  }).finally(() => {
    pending.delete(symbol)
  })

  pending.set(symbol, task)
  return task
}
