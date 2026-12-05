import { expect, it } from 'vitest'
import { formatDecimal, formatInt, formatNumber, numberFormatter } from '../../src/ui/formatNumber'

it.each([
  ['en-US', '387,298', '8,192.50'],
  ['de-DE', '387.298', '8.192,50'],
  ['fr-FR', '387\u202f298', '8\u202f192,50'],
])('formats counts and measurements for %s', (locale, count, measurement) => {
  expect(formatInt(387298, locale)).toBe(count)
  expect(formatDecimal(8192.5, 2, locale)).toBe(measurement)
})

it('keeps zero unsigned, trims optional places and handles missing readings', () => {
  for (const zero of [0, -0]) expect(formatInt(zero, 'en-US')).toBe('0')
  expect(formatNumber(1.5, 0, 3, 'de-DE')).toBe('1,5')
  for (const missing of [NaN, Infinity, -Infinity]) expect(formatInt(missing)).toBe('Unavailable')
})

it('reuses a formatter for the same locale and precision', () => {
  expect(numberFormatter(0, 2)).toBe(numberFormatter(0, 2))
  expect(numberFormatter(0, 2)).not.toBe(numberFormatter(2, 2))
})
