import { instruments } from '../config/instruments.js'

const cache = new Map()
const CACHE_MS = 5 * 60 * 1000
const CONCURRENCY = 4

function toEastmoneySecid(symbol) {
  const market = symbol.startsWith('sh') ? '1' : '0'
  return `${market}.${symbol.slice(2)}`
}

async function fetchEastmoneyIntraday(symbol) {
  const secid = toEastmoneySecid(symbol)
  const response = await fetch(
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}&fields1=f1,f2,f3&fields2=f51,f53&klt=5&fqt=1&end=20500101&lmt=90`,
    {
      signal: AbortSignal.timeout(3500),
      headers: { Referer: 'https://quote.eastmoney.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
    }
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const rows = payload?.data?.klines || []
  return rows
    .map(line => Number(String(line).split(',')[1]))
    .filter(value => Number.isFinite(value) && value > 0)
    .slice(-90)
}

async function fetchTencentMinuteSeries(code) {
  const response = await fetch(`https://proxy.finance.qq.com/ifzqgtimg/appstock/app/minute/query?code=${code}`, {
    signal: AbortSignal.timeout(5000),
    headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = await response.json()
  const rows = payload.data?.[code]?.data?.data || []
  return rows
    .map(row => String(row).split(' '))
    .filter(parts => parts[0] && parts[0] <= '1500')
    .map(parts => Number(parts[1]))
    .filter(value => Number.isFinite(value) && value > 0)
}

async function fetchSeries(instrument) {
  const cached = cache.get(instrument.id)
  if (cached && Date.now() - cached.time < CACHE_MS) return cached.values
  let values = []
  try {
    values = await fetchEastmoneyIntraday(instrument.providerSymbol)
  } catch {
    values = []
  }
  if (!values.length) {
    values = await fetchTencentMinuteSeries(instrument.providerSymbol)
  }
  if (values.length) {
    cache.set(instrument.id, { time: Date.now(), values })
  }
  return values
}

export async function getIntraday(customSymbols = []) {
  const targets = instruments.filter(item => /^(sh|sz|bj)\d{6}$/.test(item.providerSymbol))
  for (const symbol of [...new Set(customSymbols)].slice(0, 30)) {
    if (/^(sh|sz|bj)\d{6}$/.test(symbol)) targets.push({ id: `custom-${symbol}`, providerSymbol: symbol })
  }

  const results = {}
  const queue = [...targets]

  async function worker() {
    while (queue.length) {
      const instrument = queue.shift()
      try {
        results[instrument.id] = await fetchSeries(instrument)
      } catch {
        results[instrument.id] = []
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()))
  return results
}
