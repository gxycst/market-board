const cache = new Map()
const pending = new Map()
const CACHE_MS = 30 * 60 * 1000
const MAX_SYMBOLS = 8

function normalizeSymbol(raw) {
  const cleaned = String(raw || '').trim().toUpperCase()
  if (!cleaned) return null

  // 兼容 6 位 A 股/ETF 代码或 SH/SZ 前缀，统一转成 Yahoo Finance 代码（.SS / .SZ）
  const cnPrefixed = cleaned.match(/^(SH|SZ)(\d{6})$/)
  if (cnPrefixed) {
    const suffix = cnPrefixed[1] === 'SZ' ? 'SZ' : 'SS'
    return {
      input: cleaned,
      providerSymbol: `${cnPrefixed[2]}.${suffix}`
    }
  }
  const cnSuffix = cleaned.match(/^(\d{6})\.(SH|SS|SZ)$/)
  if (cnSuffix) {
    const suffix = cnSuffix[2] === 'SZ' ? 'SZ' : 'SS'
    return {
      input: cleaned,
      providerSymbol: `${cnSuffix[1]}.${suffix}`
    }
  }
  const cnDigits = cleaned.match(/^(\d{6})$/)
  if (cnDigits) {
    const code = cnDigits[1]
    const suffix = code.startsWith('6') || code.startsWith('5') ? 'SS' : 'SZ'
    return {
      input: cleaned,
      providerSymbol: `${code}.${suffix}`
    }
  }

  // 美股 / ETF / 指数代码（如 DXJ, QQQ, BRK-B, ^GSPC, ^N225）
  if (!/^[A-Z0-9^.=_-]{1,20}$/.test(cleaned)) return null
  return {
    input: cleaned,
    providerSymbol: cleaned
  }
}

function formatUtcDate(unixSeconds) {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10)
}

async function fetchYahooHistory(providerSymbol, displaySymbol) {
  const encoded = encodeURIComponent(providerSymbol)
  const nowSec = Math.floor(Date.now() / 1000) + 86400
  const urls = [
    `https://query1.finance.yahoo.com/v8/finance/chart/${encoded}?period1=0&period2=${nowSec}&interval=1d&includeAdjustedClose=true`,
    `https://query2.finance.yahoo.com/v8/finance/chart/${encoded}?period1=0&period2=${nowSec}&interval=1d&includeAdjustedClose=true`
  ]

  let lastError = null
  for (const url of urls) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(12000),
        headers: { 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const result = payload?.chart?.result?.[0]
      if (!result) throw new Error(payload?.chart?.error?.description || '未找到该标的')

      const meta = result.meta || {}
      const timestamps = result.timestamp || []
      const closes = result.indicators?.quote?.[0]?.close || []
      const adjCloses = result.indicators?.adjclose?.[0]?.adjclose || []

      const byDate = new Map()
      for (let i = 0; i < timestamps.length; i += 1) {
        const ts = timestamps[i]
        const close = Number(closes[i])
        if (!Number.isFinite(ts) || !Number.isFinite(close) || close <= 0) continue
        const adj = Number(adjCloses[i])
        const date = formatUtcDate(ts)
        byDate.set(date, {
          date,
          close: Number(close.toFixed(4)),
          adjClose: Number.isFinite(adj) && adj > 0 ? Number(adj.toFixed(4)) : Number(close.toFixed(4))
        })
      }

      const points = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date))
      if (!points.length) throw new Error('无可用历史价格数据')

      const lastPoint = points[points.length - 1]
      const prevPoint = points.length >= 2 ? points[points.length - 2] : null
      const price = Number.isFinite(meta.regularMarketPrice) ? meta.regularMarketPrice : lastPoint.close
      // 注意：当查询 period1=0 时，Yahoo 的 meta.chartPreviousClose 是历史首日前收盘价而非昨收，优先取倒数第二个交易日收盘价
      const previousClose = prevPoint?.close
        ?? (Number.isFinite(meta.previousClose) ? meta.previousClose : lastPoint.close)

      return {
        symbol: displaySymbol || meta.symbol || providerSymbol,
        name: meta.shortName || meta.longName || providerSymbol,
        currency: meta.currency || 'USD',
        price,
        previousClose,
        points
      }
    } catch (error) {
      lastError = error
    }
  }
  throw lastError || new Error(`无法获取 ${displaySymbol} 历史数据`)
}

async function fetchOne(raw) {
  const normalized = normalizeSymbol(raw)
  if (!normalized) {
    return { symbol: String(raw || '').trim().toUpperCase(), error: '无效代码' }
  }

  const cacheKey = normalized.providerSymbol
  const cached = cache.get(cacheKey)
  if (cached && Date.now() - cached.time < CACHE_MS) {
    return cached.data
  }
  if (pending.has(cacheKey)) {
    return pending.get(cacheKey)
  }

  const task = (async () => {
    const data = await fetchYahooHistory(normalized.providerSymbol, normalized.input)
    cache.set(cacheKey, { time: Date.now(), data })
    return data
  })().catch(error => ({
    symbol: normalized.input,
    error: error.message || '加载失败'
  })).finally(() => {
    pending.delete(cacheKey)
  })

  pending.set(cacheKey, task)
  return task
}

export async function getCompareHistory(rawSymbols = []) {
  const unique = [...new Set(rawSymbols.map(s => String(s || '').trim()).filter(Boolean))].slice(0, MAX_SYMBOLS)
  if (!unique.length) return { series: [] }
  const series = await Promise.all(unique.map(symbol => fetchOne(symbol)))
  return { series }
}
