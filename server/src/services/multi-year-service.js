const cache = new Map()
const pending = new Map()
const CACHE_MS = 6 * 60 * 60 * 1000
const RETRY_COOLDOWN_MS = 10 * 1000
const CONCURRENCY = 2

function dateMonthsAgo(months) {
  const date = new Date()
  date.setMonth(date.getMonth() - months)
  return date.toISOString().slice(0, 10)
}

function findBaseClose(rows, months) {
  const cutoff = dateMonthsAgo(months)
  let match = null
  for (const row of rows) {
    if (row.day <= cutoff) match = row
    else break
  }
  if (!match) return null
  return Number.isFinite(match.close) && match.close > 0 ? match.close : null
}

function toEastmoneySecid(symbol) {
  const market = symbol.startsWith('sh') ? '1' : '0'
  return `${market}.${symbol.slice(2)}`
}

async function fetchTencentWeekly(symbol) {
  const response = await fetch(`https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get?param=${symbol},week,,,275,qfq`, {
    headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
    signal: AbortSignal.timeout(6000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const entry = payload?.data?.[symbol]
  const rows = entry?.qfqweek || entry?.week || []
  return rows
    .map(row => ({ day: String(row[0] || ''), close: Number(row[2]) }))
    .filter(row => row.day && Number.isFinite(row.close) && row.close > 0)
}

async function fetchEastmoneyWeekly(symbol) {
  const secid = toEastmoneySecid(symbol)
  const response = await fetch(
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3&fields2=f51,f53&klt=102&fqt=1&end=20500101&lmt=275`,
    {
      headers: { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
      signal: AbortSignal.timeout(6000)
    }
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const rows = payload?.data?.klines || []
  return rows
    .map(line => {
      const [day, close] = String(line).split(',')
      return { day: String(day || ''), close: Number(close) }
    })
    .filter(row => row.day && Number.isFinite(row.close) && row.close > 0)
}

async function fetchMultiYearBases(symbol) {
  const cached = cache.get(symbol)
  if (cached) {
    const ttl = cached.ok ? CACHE_MS : RETRY_COOLDOWN_MS
    if (Date.now() - cached.time < ttl) return cached.value
  }
  if (pending.has(symbol)) return pending.get(symbol)

  const task = (async () => {
    let rows = []
    try {
      rows = await fetchTencentWeekly(symbol)
    } catch {
      rows = []
    }
    if (!rows.length) {
      rows = await fetchEastmoneyWeekly(symbol)
    }
    if (!rows.length) throw new Error('empty weekly series')
    const value = {
      close2m: findBaseClose(rows, 2),
      close3m: findBaseClose(rows, 3),
      close6m: findBaseClose(rows, 6),
      close2y: findBaseClose(rows, 24),
      close3y: findBaseClose(rows, 36),
      close5y: findBaseClose(rows, 60)
    }
    cache.set(symbol, { time: Date.now(), ok: true, value })
    return value
  })().catch(() => {
    const empty = { close2m: null, close3m: null, close6m: null, close2y: null, close3y: null, close5y: null }
    cache.set(symbol, { time: Date.now(), ok: false, value: empty })
    return empty
  }).finally(() => {
    pending.delete(symbol)
  })

  pending.set(symbol, task)
  return task
}

function pctChange(price, base) {
  if (!Number.isFinite(price) || !Number.isFinite(base) || base <= 0) return null
  return (price - base) / base * 100
}

export async function getMultiYearChanges(instruments, quotes) {
  const quoteById = new Map(quotes.map(item => [item.id, item]))
  const results = new Map()
  const queue = [...instruments]

  async function worker() {
    while (queue.length) {
      const instrument = queue.shift()
      const { close2m, close3m, close6m, close2y, close3y, close5y } = await fetchMultiYearBases(instrument.providerSymbol)
      const price = quoteById.get(instrument.id)?.price
      results.set(instrument.id, {
        twoMonthChangePercent: pctChange(price, close2m),
        threeMonthChangePercent: pctChange(price, close3m),
        sixMonthChangePercent: pctChange(price, close6m),
        twoYearChangePercent: pctChange(price, close2y),
        threeYearChangePercent: pctChange(price, close3y),
        fiveYearChangePercent: pctChange(price, close5y)
      })
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()))
  return results
}
