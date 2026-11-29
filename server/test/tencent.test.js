import test from 'node:test'
import assert from 'node:assert/strict'
import { parseTencentCnStock } from '../src/providers/tencent.js'

const instrument = {
  id: 'nasdaq-etf-guotai',
  name: '纳指国泰',
  displayCode: '513100.SH',
  assetType: 'stock-cn',
  marketGroup: '纳指'
}

function fields(overrides = {}) {
  const values = Array(87).fill('')
  values[1] = '纳指ETF国泰'
  values[3] = '2.108'
  values[4] = '2.073'
  values[30] = '20261127161447'
  values[31] = '0.035'
  values[32] = '1.69'
  values[62] = '10.71'
  values[63] = '1.64'
  values[67] = '2.577'
  values[68] = '1.664'
  values[70] = '-5.85'
  values[77] = '21.10'
  values[78] = '1.7407'
  values[79] = '9.51'
  values[82] = 'CNY'
  for (const [index, value] of Object.entries(overrides)) values[Number(index)] = String(value)
  return values
}

test('parses all ETF quote, premium, YTD, 1Y, and 52w fields from Tencent', () => {
  const quote = parseTencentCnStock(instrument, fields())
  assert.equal(quote.name, '纳指国泰')
  assert.equal(quote.price, 2.108)
  assert.equal(quote.change, 0.035)
  assert.equal(quote.changePercent, 1.69)
  assert.equal(quote.premiumRate, 21.1)
  assert.equal(quote.iopv, 1.7407)
  assert.equal(quote.oneWeekChangePercent, 1.64)
  assert.equal(quote.oneMonthChangePercent, -5.85)
  assert.equal(quote.ytdChangePercent, 10.71)
  assert.equal(quote.oneYearChangePercent, 9.51)
  assert.equal(quote.high52w, 2.577)
  assert.equal(quote.low52w, 1.664)
  assert.ok(Math.abs(quote.drawdownFrom52wHigh - ((2.108 - 2.577) / 2.577 * 100)) < 1e-10)
  assert.equal(quote.status, 'ok')
})

test('handles suspended ETF reported at zero using previous close', () => {
  const quote = parseTencentCnStock(instrument, fields({ 3: '0.000', 31: '-2.073', 32: '-100.00' }))
  assert.equal(quote.price, 2.073)
  assert.equal(quote.change, 0)
  assert.equal(quote.changePercent, 0)
  assert.equal(quote.status, 'suspended')
})

test('ignores pre-market -100 sentinel premium rate', () => {
  const quote = parseTencentCnStock(instrument, fields({ 77: '-100.00', 78: '' }))
  assert.equal(quote.premiumRate, null)
  assert.equal(quote.iopv, null)
})
