import { duration, rate, stream, type Stroke } from './sevenDrops'

const { sin, cos, exp, PI, sqrt, round } = Math
const tau = 2 * PI
const frames = (seconds: number) => round(seconds * rate)

// Modal synthesis. The vibrating tongue, the clay walls and the enclosed air
// start together, but couple to the fingertip and shed energy at different rates.
function jar(hit: Stroke) {
  const { f, type, force, hold, start, player } = hit
  const random = stream(start + 167 * player)
  const palm = type === 'Palm', tap = type === 'Tap'
  const sound = new Float64Array(frames(tap ? .19 : palm && hold === 1 ? 1.1 : 1.8))
  const colour = 1 + .13 * random() + .43 * (force - .8)
  const belly = 201 + 4 * (player % 4) + 2 * random()
  const life = 1 + .062 * random()
  // Each time constant is in seconds. Integrate the pitch offset to avoid
  // a phase jump as the water settles. The modes do not share an envelope.
  function mode(freq: number, amp: number, decay: number, attack: number, bend = 0, settle = .016) {
    const w = tau * freq / rate
    const rise = exp(-1 / (rate * attack)), loss = exp(-1 / (rate * decay * life))
    const drift = exp(-1 / (rate * settle))
    let phase = .53 * random(), envelope = amp, pad = 1
    const n = Math.min(sound.length, frames(10 * decay))
    for (let i = 0; i < n; i++) {
      sound[i] += sin(phase) * envelope * (1 - pad) ** 2
      phase += w * (1 + bend)
      bend *= drift
      pad *= rise
      envelope *= loss
    }
  }

  // The wet pad excites a broad band of the clay during the first few ms.
  function brush(freq: number, q: number, amp: number, decay: number) {
    const w = tau * freq / rate, a = sin(w) / (2 * q)
    const drive = sqrt(a) / (1 + a), fb = 2 * cos(w) / (1 + a), damp = (1 - a) / (1 + a)
    let n1 = 0, n2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < frames(9 * decay); i++) {
      const t = i / rate, n = random()
      const y = drive * (n - n2) + fb * y1 - damp * y2
      sound[i] += amp * y * exp(-t / decay) * (1 - exp(-t / .002)) ** 2
      n2 = n1
      n1 = n
      y2 = y1
      y1 = y
    }
  }

  if (tap) {
    brush(960 + 75 * random(), 2.4, 1, .016)
    brush(1870, 2.8, .45, .011)
    mode(459 + 24 * random(), .58, .018, .002)
    mode(belly, .28, .028, .003)
  } else if (palm) {
    mode(f, 1, .17, .0055, .05)
    mode(f * 2.001, .56, .102 * hold, .0043, .042)
    mode(f * 3.004, .39, .083, .0035, .035)
    mode(f * 4.12, .17, .043, .003, -.022)
    mode(belly, .61, .055, .004, -.14)
    brush(580, 1.9, .63, .017)
  } else {
    const bend = -.065 - .014 * force + random() * .01
    const length = .213 * hold * (440 / f) ** .09
    // Two faces of the rib flex together. A quieter neighbour beats slowly
    // against the centre. The upper modes put a little clay in the clear note.
    mode(f, .94, length, .005, bend)
    mode(f * 1.0031, .22, length * .86, .011, bend * .81)
    mode(f * 2.002, .39 * colour, .163 * hold, .0052, bend * .57)
    mode(f * 3.011, .18 * colour, .113 * hold, .0041, bend * .49)
    mode(f * 2.67, .109 * colour, .041, .0038, -.045)
    mode(f * 4.17, .10 * colour, .034, .0031, .034)
    mode(f * 5.38, .047 * colour, .023, .0028)
    mode(belly, .54, .074, .004, -.136, .021)
    mode(belly * 3.37, .23, .043, .003, -.11)
    brush(705 + 85 * random(), 3.1, .59, .022)
    brush(1580 + 175 * random(), 2.8, .39 * colour, .015)
  }
  const fade = frames(.04)
  for (let i = 0; i < fade; i++) sound[sound.length - 1 - i] *= .5 - .5 * cos(PI * i / fade)
  return sound
}

// Early reflections from the sand and softer scattered returns from the dune.
// The farthest returns lose their high frequencies. No repeating echo.
export function place(hit: Stroke, capacity: number) {
  const x = jar(hit)
  const length = Math.min(capacity, x.length + frames(.31))
  const stem = new Float32Array(2 * length)
  const random = stream(hit.player * 331)
  const pan = (hit.player - 4) * .18 + .018 * random()
  function path(time: number, direction: number, gain: number, alpha: number) {
    const delay = frames(time)
    const angle = PI * (1 + direction) / 4
    const left = hit.force * gain * cos(angle), right = hit.force * gain * sin(angle)
    let air = 0
    const n = Math.min(length - delay, x.length)
    for (let i = 0; i < n; i++) {
      air += alpha * (x[i] - air)
      const j = (delay + i) * 2
      stem[j] += air * left
      stem[j + 1] += air * right
    }
  }
  path(0, pan, 1, .76)
  path(.0065 + random() * .001, pan * .67, .116, .39)
  for (let i = 0; i < 25; i++) {
    const delay = .014 + i * .0116 + random() * .005
    path(delay, .88 * random(), .1 * exp(-delay / .114) * (i % 2 ? -1 : 1), .32 - delay * .8)
  }
  const fade = frames(.059)
  for (let i = 0; i < fade; i++) {
    const gain = .5 - .5 * cos(PI * i / fade)
    stem[stem.length - 2 - 2 * i] *= gain
    stem[stem.length - 1 - 2 * i] *= gain
  }
  return stem
}

// Apply the listening study's measured gain to each stroke before
// summing. The two integer contributions of a unison stay exact.
export const gain = 11322.69828760694

export function stones(hits: readonly Stroke[]) {
  const length = frames(duration)
  const left = new Float32Array(length), right = new Float32Array(length)
  for (const hit of hits) {
    const stem = place(hit, length - hit.start)
    for (let i = 0, j = hit.start; i < stem.length; i += 2, j++) {
      left[j] += round(stem[i] * gain) / 32768
      right[j] += round(stem[i + 1] * gain) / 32768
    }
  }
  return [left, right]
}
