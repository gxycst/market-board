import { QuoteProvider, withCommonFields } from './base.js'

const ENDPOINT = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol'
const CACHE_MS = 10_000

function parseNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const cleaned = value.replaceAll(',', '').replaceAll('%', '').replaceAll('+', '').trim()
  if (!cleaned) return null
  const parsed = Number.parseFloat(cleaned)
  return Number.isFinite(parsed) ? parsed : null
}

export class CnbcProvider extends QuoteProvider {
  constructor() {
    super('cnbc')
    this.cache = new Map()
  }

  async fetchQuotes(instruments) {
    if (!instruments.length) return []
    const now = Date.now()
    const fresh = instruments.every(item => {
      const entry = this.cache.get(item.id)
      return entry && now - entry.time < CACHE_MS
    })
    if (fresh) return instruments.map(item => this.cache.get(item.id).quote)

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5000)
    try {
      const symbols = instruments.map(item => item.providerSymbol).join('|')
      const url = `${ENDPOINT}?symbols=${encodeURIComponent(symbols)}&requestMethod=itv&noform=1&exthrs=1&output=json`
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const payload = await response.json()
      const rawQuotes = payload?.FormattedQuoteResult?.FormattedQuote
      const list = Array.isArray(rawQuotes) ? rawQuotes : (rawQuotes ? [rawQuotes] : [])
      const bySymbol = new Map(list.map(entry => [entry.symbol, entry]))

      return instruments.map(instrument => {
        const entry = bySymbol.get(instrument.providerSymbol)
        if (!entry) {
          return this.cache.get(instrument.id)?.quote || withCommonFields(instrument, { provider: 'cnbc' })
        }
        const price = parseNumeric(entry.last)
        const change = parseNumeric(entry.change)
        const changePercent = parseNumeric(entry.change_pct)
        const include52w = instrument.assetType !== 'futures'
        const rawHigh52w = include52w ? parseNumeric(entry.yrhiprice) : null
        const rawLow52w = include52w ? parseNumeric(entry.yrloprice) : null
        const high52w = rawHigh52w != null
          ? (price != null ? Math.max(rawHigh52w, price) : rawHigh52w)
          : null
        const low52w = rawLow52w != null
          ? (price != null && price > 0 ? Math.min(rawLow52w, price) : rawLow52w)
          : null
        const drawdownFrom52wHigh = price != null && high52w != null && high52w > 0
          ? (price - high52w) / high52w * 100
          : null
        const quote = withCommonFields(instrument, {
          price,
          change,
          changePercent,
          high52w,
          low52w,
          drawdownFrom52wHigh,
          currency: entry.currencyCode || null,
          marketTime: entry.last_time || null,
          provider: 'cnbc',
          status: price == null ? 'unavailable' : 'ok'
        })
        if (price != null) this.cache.set(instrument.id, { quote, time: Date.now() })
        return quote
      })
    } catch (error) {
      return instruments.map(instrument =>
        this.cache.get(instrument.id)?.quote || withCommonFields(instrument, { provider: 'cnbc', error: error.message })
      )
    } finally { clearTimeout(timeout) }
  }
}
