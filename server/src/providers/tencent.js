import { QuoteProvider, withCommonFields } from './base.js'

const ENDPOINT = 'https://qt.gtimg.cn/q='

function finite(value) {
  if (value == null || String(value).trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function formatMarketTime(raw) {
  if (!/^\d{14}$/.test(raw || '')) return null
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}T${raw.slice(8, 10)}:${raw.slice(10, 12)}:${raw.slice(12, 14)}`
}

export function parseTencentCnStock(instrument, fields) {
  const reportedPrice = finite(fields[3])
  const previousClose = finite(fields[4])
  const suspended = reportedPrice === 0 && previousClose != null && previousClose > 0
  const price = suspended ? previousClose : (reportedPrice != null && reportedPrice > 0 ? reportedPrice : null)
  const change = suspended
    ? 0
    : (finite(fields[31]) ?? (price != null && previousClose != null ? price - previousClose : null))
  const changePercent = suspended
    ? 0
    : (finite(fields[32]) ?? (change != null && previousClose ? change / previousClose * 100 : null))
  const rawPremiumRate = finite(fields[77])
  const premiumRate = rawPremiumRate != null && rawPremiumRate > -99.9 ? rawPremiumRate : null
  const iopv = premiumRate != null ? (finite(fields[78]) ?? finite(fields[81])) : null
  const high52w = finite(fields[67])
  const low52w = finite(fields[68])
  const drawdownFrom52wHigh = price != null && high52w != null && high52w > 0
    ? (price - high52w) / high52w * 100
    : null
  const resolvedName = instrument.custom ? (fields[1] || instrument.name) : instrument.name

  return withCommonFields({ ...instrument, name: resolvedName }, {
    price,
    change,
    changePercent,
    iopv,
    premiumRate,
    oneWeekChangePercent: finite(fields[63]),
    oneMonthChangePercent: finite(fields[70]),
    ytdChangePercent: finite(fields[62]),
    oneYearChangePercent: finite(fields[79]),
    high52w,
    low52w,
    drawdownFrom52wHigh,
    currency: fields[82] || 'CNY',
    marketTime: formatMarketTime(fields[30]),
    provider: 'tencent',
    status: suspended ? 'suspended' : (price == null ? 'unavailable' : 'ok')
  })
}

export class TencentProvider extends QuoteProvider {
  constructor() { super('tencent') }

  async fetchQuotes(instruments) {
    if (!instruments.length) return []
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 4500)
    try {
      const symbols = instruments.map(item => item.providerSymbol).join(',')
      const response = await fetch(`${ENDPOINT}${symbols}`, {
        signal: controller.signal,
        headers: { Referer: 'https://gu.qq.com/', 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const text = new TextDecoder('gb18030').decode(await response.arrayBuffer())
      const lineMap = new Map()
      for (const line of text.split(/;\s*/)) {
        const match = line.match(/^v_([^=]+)="(.*)"$/)
        if (match) lineMap.set(match[1], match[2].split('~'))
      }
      return instruments.map(instrument => {
        const fields = lineMap.get(instrument.providerSymbol)
        if (!fields?.length || !fields[1]) return withCommonFields(instrument, { provider: 'tencent' })
        return parseTencentCnStock(instrument, fields)
      })
    } finally { clearTimeout(timeout) }
  }
}
