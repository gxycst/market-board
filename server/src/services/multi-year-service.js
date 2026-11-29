const cache = new Map()
const CACHE_MS = 6 * 60 * 60 * 1000

function dateMonthsAgo(months) {
  const date = new Date()
  date.setMonth(date.getMonth() - months)
  return date.toISOString().slice(0, 10)
}

function findBaseClose(rows, months) {
  const cutoff = dateMonthsAgo(months)
  let match = null
  for (const row of rows) {
    if (row[0] <= cutoff) match = row
    else break
  }
  if (!match) return null
  const close = Number(match[2])
  return Number.isFinite(close) && close > 0 ? close : null
}

async function fetchMultiYearBases(symbol) {
  const cached = cache.get(symbol)
  if (cached && Date.now() - cached.time < CACHE_MS) return cached.value

  const response = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${symbol},week,,,275,qfq`, {
    headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' },
    signal: AbortSignal.timeout(6000)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const entry = payload?.data?.[symbol]
  const rows = entry?.qfqweek || entry?.week || []
  const value = {
    close2m: findBaseClose(rows, 2),
    close3m: findBaseClose(rows, 3),
    close6m: findBaseClose(rows, 6),
    close2y: findBaseClose(rows, 24),
    close3y: findBaseClose(rows, 36),
    close5y: findBaseClose(rows, 60)
  }
  cache.set(symbol, { time: Date.now(), value })
  return value
}

function pctChange(price, base) {
  if (!Number.isFinite(price) || !Number.isFinite(base) || base <= 0) return null
  return (price - base) / base * 100
}

export async function getMultiYearChanges(instruments, quotes) {
  const quoteById = new Map(quotes.map(item => [item.id, item]))
  const entries = await Promise.all(instruments.map(async instrument => {
    try {
      const { close2m, close3m, close6m, close2y, close3y, close5y } = await fetchMultiYearBases(instrument.providerSymbol)
      const price = quoteById.get(instrument.id)?.price
      return [instrument.id, {
        twoMonthChangePercent: pctChange(price, close2m),
        threeMonthChangePercent: pctChange(price, close3m),
        sixMonthChangePercent: pctChange(price, close6m),
        twoYearChangePercent: pctChange(price, close2y),
        threeYearChangePercent: pctChange(price, close3y),
        fiveYearChangePercent: pctChange(price, close5y)
      }]
    } catch {
      return [instrument.id, {
        twoMonthChangePercent: null,
        threeMonthChangePercent: null,
        sixMonthChangePercent: null,
        twoYearChangePercent: null,
        threeYearChangePercent: null,
        fiveYearChangePercent: null
      }]
    }
  }))
  return new Map(entries)
}
