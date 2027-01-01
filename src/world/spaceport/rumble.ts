import { PORT_RATE } from './portSound'

const RATE = 2 * PORT_RATE
const N = RATE * 20

function low(hz: number) {
  const k = 1 - Math.exp(-2 * Math.PI * hz / RATE)
  let y = 0
  return (x: number) => (y += k * (x - y))
}

function band(a: number, b: number) {
  const high = low(a), lo = low(b), roll = low(b)
  const gain = Math.sqrt(RATE / (b - a))
  return (x: number) => {
    const u = roll(lo(x))
    return (u - high(u)) * gain
  }
}

function smooth(t: number) {
  t = Math.max(0, Math.min(1, t))
  return t * t * (3 - 2 * t)
}

/** Keep the approved noise sequence and canyon delays at their original
 * rate. Average adjacent samples for the 22.05 kHz mono playback buffer.
 * The longest echo needs 35623 samples of history. */
export function renderRumble() {
  const history = new Float32Array(65536)
  const data = new Float32Array(N)
  let seed = 102488
  function noise() {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed / 2147483648
  }
  const body = band(38, 95), wash = band(86, 231), edge = band(187, 693), air = band(400, 1430)
  const roll = low(5), rise = low(2), hill = low(44), canyon = low(137)
  for (let i = 0; i < N; i++) {
    const t = i / RATE, remain = 17 - t
    const y = 16 + 206 * (Math.max(0, remain) / 40) ** 2
    const d = Math.hypot(37, y - 1.7)
    const gain = smooth(t / 3) * smooth(remain / 4.9) * 48 / (28 + d)
    const ripples = 1 + .21 * Math.tanh(roll(noise()) * 54) + .13 * Math.tanh(rise(noise()) * 72)
    const dry = gain * ripples * (.56 * body(noise()) + .28 * wash(noise()) + .118 * edge(noise()) + .046 * air(noise()))
    const early = hill(history[(i - 10538) & 65535] * .25 + history[(i - 19401) & 65535] * .19)
    const late = canyon(history[(i - 27107) & 65535] * .13 + history[(i - 35623) & 65535] * .09)
    history[i & 65535] = (.39 * Math.tanh(dry) + early + late) * smooth((20 - t) / 1.8)
    if (i & 1) {
      const j = i >> 1
      data[N - 1 - j] = data[j] = (history[i & 65535] + history[(i - 1) & 65535]) * .5
    }
  }
  return data
}
