/** Eight bars of sixteenths. All timestamps, including the flams, are in seconds. */
export const step = 60 / 170 / 4
export const loop = 128 * step
export const roles = ['bass', 'snareClick', 'hihat', 'chirpLead', 'dancer'] as const
export type Role = typeof roles[number]
type Mouth = Exclude<Role, 'dancer'>
export type Hit = { at: number; role: Mouth; hz: number; level: number; kick: boolean; fill: boolean }
const tau = 2 * Math.PI
const hz = (key: number) => 440 * 2 ** ((key - 69) / 12)

function compose() {
  const notes: Hit[] = []
  const roots = [38, 38, 34, 36, 38, 41, 34, 36]
  const calls = [
    [[2, 74], [3, 77], [6, 81], [9, 79], [11, 77]],
    [[1, 72], [3, 74], [8, 69], [14, 72]],
    [[2, 74], [3, 77], [6, 81], [10, 84], [11, 81]],
    [[1, 79], [4, 76], [7, 74], [13, 69], [15, 72]],
  ]
  for (let bar = 0; bar < 8; bar++) {
    function add(s: number, role: Mouth, pitch: number, level: number, kick = false, fill = false) {
      notes.push({ at: (bar * 16 + s) * step, role, hz: pitch, level, kick, fill })
    }
    const root = roots[bar]
    add(0, 'bass', hz(root), .92, true)
    add(bar % 2 ? 3 : 6, 'bass', hz(root + 12), .55)
    add(bar % 4 === 3 ? 9 : 10, 'bass', hz(root), .94, true)
    if (bar % 2) add(7, 'bass', hz(root + 7), .48)
    if (bar !== 7) add(bar % 2 ? 14 : 13, 'bass', hz(root + (bar % 2 ? 7 : 0)), .6)
    for (const s of [4, 12]) {
      add(s, 'snareClick', 392, .85)
      add(s + .21, 'snareClick', 631, .48)
      if ((bar + s / 4) % 3 === 0) add(s + .49, 'snareClick', 805, .25)
    }
    for (const s of bar % 2 ? [2, 6, 11, 15] : [3, 7, 9, 14]) add(s + .05, 'snareClick', 740, .25)
    for (let s = 0; s < 16; s++) {
      if (s === 12 && bar === 7) continue
      add(s + (s % 2 ? .055 : 0), 'hihat', [2900, 3800, 3240, 4180][s % 4], [.32, .18, .52, .23][s % 4])
      if (s > 12 && (bar === 3 || bar === 7)) add(s + .52, 'hihat', 4600, .43)
    }
    for (const [s, key] of calls[bar % 4]) {
      if (bar === 7 && s > 8) continue
      add(s, 'chirpLead', hz(key + (bar === 5 ? 5 : 0)), s % 2 ? .61 : .76)
    }
    // A parked audience or a toot wakes the answering voices.
    for (const s of [5, 5.55, 13, 13.42, 13.77]) add(s, 'snareClick', 940, .34, false, true)
    for (const s of [14, 14.5, 15]) add(s, 'chirpLead', hz([81, 77, 74][(s - 14) * 2]), .42, false, true)
  }
  return notes.sort((a, b) => a.at - b.at)
}
export const score = compose()

export function pulse(seconds: number, cheering: boolean) {
  const sixteenth = seconds / step
  const phase = (seconds % loop + loop) % loop
  const bounce = .5 + .5 * Math.cos(tau * sixteenth / 4)
  const beat = { bass: 0, snareClick: 0, hihat: 0, chirpLead: 0, kick: 0, dancer: bounce,
    sway: Math.sin(tau * sixteenth / 8), bounce, wave: tau * sixteenth / 8 }
  for (const h of score) {
    if (h.fill && !cheering) continue
    let age = phase - h.at
    if (age < -1e-8) age += loop
    if (age >= .35) continue
    const env = Math.min(1, h.level * (h.role === 'hihat' ? 2 : 1.3)) *
      Math.exp(-Math.max(0, age) / (h.role === 'hihat' ? .039 : h.role === 'snareClick' ? .065 : .108))
    beat[h.role] = Math.max(beat[h.role], env)
    if (h.kick) beat.kick = Math.max(beat.kick, env)
  }
  return beat
}
export type Pulse = ReturnType<typeof pulse>

/** Cache by mouth and pitch, leaving dynamics to the mixer. Wet reflections are
 * part of the same generated stereo buffer in the browser and in the WAV. */
export const rate = 24000
export function mouth(h: Hit, forward = false) {
  const bass = h.role === 'bass', snap = h.role === 'snareClick', hat = h.role === 'hihat'
  const duration = bass ? .315 : hat ? .049 : snap ? .126 : .188
  const n = Math.round(duration * rate)
  const left = new Float32Array(n + Math.round(rate * .42)), right = new Float32Array(left.length)
  let seed = Math.round(h.hz * 17), phase = 0, prev = 0, band = 0, low = 0
  const pan = bass ? 0 : .28 * Math.sin(h.hz * .1)
  for (let i = 0; i < n; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const t = i / rate, u = i / n, noise = seed / 2147483648 - 1
    const pitch = bass ? h.hz * (1 + .18 * Math.exp(-t * 28) - .075 * u) + (h.kick ? 140 * Math.exp(-t * 78) : 0)
      : h.hz * (1 + (snap ? 1.8 : hat ? .27 : -.28) * Math.exp(-t * 95) +
          (snap || hat ? -.24 * u : .034 * Math.sin(t * 105) - .15 * u ** 3))
    phase += tau * pitch / rate
    const tone = Math.sin(phase)
    // A noisy jet into a resonant mouth. Closing the tongue sweeps the formant.
    low += .71 * band
    band += .71 * (noise - low - .63 * band)
    const air = .44 * band + .22 * (noise - prev)
    const body = bass
      ? .49 * Math.tanh(1.35 * tone + .36 * Math.sin(phase * 2) + .18 * Math.sin(phase * 3)) *
        Math.exp(-t * 6) + (h.kick ? .23 * air * Math.exp(-t * 180) : 0)
      : snap ? .52 * tone * Math.exp(-t * 77) + .47 * air * Math.exp(-t * 33) + .25 * Math.sin(phase * .48) * Math.exp(-t * 24)
      : hat ? (.32 * (noise - prev * .7) + .22 * air + .14 * tone) * Math.exp(-t * 102)
      : (.205 * Math.sin(phase + .67 * Math.sin(phase * 2)) + .07 * Math.sin(phase * 2) + .055 * air) *
        Math.exp(-t * 12) * (1 + .24 * Math.sin(t * 128))
    prev = noise
    // Keep the throat's third and fourth partials audible on small speakers.
    const close = !forward ? body : bass
      ? body * .66 + (.155 * Math.sin(3*phase) + .093 * Math.sin(4*phase)) * Math.exp(-t * 7)
      : snap ? 1.48 * Math.tanh(body + .19 * air * Math.exp(-t * 49))
      : hat ? 1.6 * body : body
    const v = close * (forward ? .84 : 1) * Math.min(1, t * (bass || (!snap && !hat) ? 350 : 2900), (1 - u) * 9)
    left[i] = v * (1 - pan)
    right[i] = v * (1 + pan)
  }
  for (let i = 0; i < left.length; i++) {
    const fade = Math.min(1, (left.length - i) / 340)
    if (i > 1241) left[i] += right[i - 1241] * (bass ? .085 : .24) * fade
    if (i > 1793) right[i] += left[i - 1793] * (bass ? .09 : .28) * fade
    if (i > 3176) left[i] += left[i - 3176] * .12 * fade
    if (i > 3991) right[i] += right[i - 3991] * .13 * fade
  }
  return [left, right]
}
export const voiceKey = (h: Hit) => h.role + h.hz + h.kick
