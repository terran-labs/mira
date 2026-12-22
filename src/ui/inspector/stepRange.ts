/** A native range for a discrete set of renderer settings. The thumb uses consecutive
 * indices, while the readout and screen reader always report the underlying unit. */
export function bindStepRange(
  input: HTMLInputElement,
  output: HTMLOutputElement,
  stops: readonly number[],
  format: (stop: number) => string,
  apply: (stop: number) => void,
) {
  input.type = 'range'
  input.min = '0'
  input.max = String(Math.max(0, stops.length - 1))
  input.step = '1'
  const nearest = (value: number) => {
    if (stops.length === 0 || !Number.isFinite(value)) return 0
    let best = 0
    for (let i = 1; i < stops.length; i++) {
      if (Math.abs(stops[i] - value) < Math.abs(stops[best] - value)) best = i
    }
    return best
  }
  const display = (value: number) => {
    const text = format(value)
    output.textContent = text
    input.setAttribute('aria-valuetext', text)
  }
  input.addEventListener('input', () => {
    const stop = stops[input.valueAsNumber]
    if (stop === undefined) return
    display(stop)
    apply(stop)
  })
  return {
    sync(value: number) {
      input.value = String(nearest(value))
      display(value)
    },
    fraction: (value: number) => stops.length > 1 ? nearest(value) / (stops.length - 1) : 0,
  }
}
