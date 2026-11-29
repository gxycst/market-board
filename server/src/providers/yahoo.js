import { QuoteProvider, withCommonFields } from './base.js'

const CACHE_MS = 10_000

export class YahooProvider extends QuoteProvider {
  constructor() {
    super('yahoo')
    this.cache = new Map()
  }

  async fetchQuotes(instruments) {
    return Promise.all(instruments.map(async instrument => {
      const cached = this.cache.get(instrument.id)
      if (cached && Date.now() - cached.time < CACHE_MS) return cached.quote

      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), 4500)
      try {
        const symbol = encodeURIComponent(instrument.providerSymbol)
        let response
        for (let attempt = 0; attempt < 2; attempt += 1) {
          response = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?range=1d&interval=1m`, {
            signal: controller.signal,
            headers: { 'User-Agent': 'Mozilla/5.0 MarketBoard/0.1' }
          })
          if (response.ok || attempt === 1) break
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const result = (await response.json()).chart?.result?.[0]
        const meta = result?.meta || {}
        const price = Number.isFinite(meta.regularMarketPrice) ? meta.regularMarketPrice : null
        const previousClose = Number.isFinite(meta.chartPreviousClose) ? meta.chartPreviousClose : null
        const change = price != null && previousClose != null ? price - previousClose : null
        const quote = withCommonFields(instrument, {
          price,
          change,
          changePercent: change != null && previousClose ? change / previousClose * 100 : null,
          currency: meta.currency || null,
          marketTime: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null,
          provider: 'yahoo',
          status: price == null ? 'unavailable' : 'ok'
        })
        if (price != null) this.cache.set(instrument.id, { quote, time: Date.now() })
        return quote
      } catch (error) {
        if (cached) return cached.quote
        return withCommonFields(instrument, { provider: 'yahoo', error: error.message })
      } finally { clearTimeout(timeout) }
    }))
  }
}
