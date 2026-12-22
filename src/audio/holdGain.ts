/** Hold the current gain before replacing its fade. Firefox ESR lacks the native hold. */
export function holdGain(gain: AudioParam, now: number): void {
  if (!Number.isFinite(now)) return
  if (typeof gain.cancelAndHoldAtTime === 'function') {
    gain.cancelAndHoldAtTime(now)
    return
  }
  const current = Number.isFinite(gain.value) ? gain.value : 0
  gain.cancelScheduledValues(now)
  gain.setValueAtTime(current, now)
}
