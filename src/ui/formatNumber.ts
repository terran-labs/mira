// Numeric keys keep HUD updates from allocating option objects or cache keys.
const locales = new Map<string | undefined, Map<number, Intl.NumberFormat>>()
let defaultIntFormatter: Intl.NumberFormat | undefined
let defaultDec1Formatter: Intl.NumberFormat | undefined
const defaultIntCache: (string | undefined)[] = new Array(256)

export function numberFormatter(min: number, max: number, locale?: string): Intl.NumberFormat {
  if (locale === undefined) {
    if (min === 0 && max === 0) return defaultIntFormatter ??= new Intl.NumberFormat(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    if (min === 1 && max === 1) return defaultDec1Formatter ??= new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  }
  let formats = locales.get(locale)
  if (!formats) locales.set(locale, formats = new Map())
  const key = min * 101 + max
  let formatter = formats.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { minimumFractionDigits: min, maximumFractionDigits: max })
    formats.set(key, formatter)
  }
  return formatter
}

export function formatNumber(value: number, min: number, max: number, locale?: string): string {
  if (!Number.isFinite(value)) return 'Unavailable'
  const v = value || 0
  if (locale === undefined && min === 0 && max === 0 && v >= 0 && v <= 255 && (v | 0) === v) {
    return defaultIntCache[v] ??= numberFormatter(0, 0).format(v)
  }
  return numberFormatter(min, max, locale).format(v)
}

export const formatInt = (value: number, locale?: string) => formatNumber(value, 0, 0, locale)
export const formatDecimal = (value: number, digits: number, locale?: string) => formatNumber(value, digits, digits, locale)
