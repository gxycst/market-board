import test from 'node:test'
import assert from 'node:assert/strict'
import { removeSplitGlitches } from '../src/services/premium-history-service.js'

const pt = (date, premiumRate) => ({ date, premiumRate })

test('drops isolated split-day spikes in premium history', () => {
  const result = removeSplitGlitches([
    pt('2022-07-01', -0.6), pt('2022-07-04', 297.9), pt('2022-07-05', -0.8), pt('2022-07-06', -0.5)
  ])
  assert.deepEqual(result.map(p => p.date), ['2022-07-01', '2022-07-05', '2022-07-06'])
})

test('keeps genuine sustained high premium', () => {
  const series = [pt('a', 2), pt('b', 12), pt('c', 25), pt('d', 36), pt('e', 30), pt('f', 22)]
  assert.equal(removeSplitGlitches(series).length, series.length)
})
