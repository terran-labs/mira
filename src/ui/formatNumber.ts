// Numeric keys keep HUD updates from allocating option objects or cache keys.
const locales = new Map<string | undefined, Map<number, Intl.NumberFormat>>()

export function numberFormatter(min: number, max: number, locale?: string): Intl.NumberFormat {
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
  return Number.isFinite(value) ? numberFormatter(min, max, locale).format(value || 0) : 'Unavailable'
}

export const formatInt = (value: number, locale?: string) => formatNumber(value, 0, 0, locale)
export const formatDecimal = (value: number, digits: number, locale?: string) => formatNumber(value, digits, digits, locale)
