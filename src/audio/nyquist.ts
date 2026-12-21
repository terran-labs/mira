/**
 * Clamp Web Audio filter and oscillator frequencies to a context's valid [min, Nyquist] range.
 *
 * Chromium on Android defaults to a 32 kHz AudioContext (src/audio/params.ts, Nyquist = 16 kHz)
 * and players can select lower rates via audio.sampleRate. Setting a BiquadFilterNode frequency
 * above sampleRate / 2 emits Blink's nominal-range clamp warning on every write.
 */
const DEFAULT_NYQUIST = 24000

type RateSource = { sampleRate?: number } | { context?: { sampleRate?: number } } | null | undefined

export function nyquistOf(source?: RateSource): number {
  const rate = source && 'sampleRate' in source
    ? source.sampleRate
    : source && 'context' in source
      ? source.context?.sampleRate
      : undefined
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0 ? rate * 0.5 : DEFAULT_NYQUIST
}

export function clampAudioHz(source: RateSource, hz: number, min = 0): number {
  const hi = nyquistOf(source)
  const lo = Number.isFinite(min) && min >= 0 ? Math.min(min, hi) : 0
  if (!Number.isFinite(hz)) return lo
  return hz < lo ? lo : hz > hi ? hi : hz
}
