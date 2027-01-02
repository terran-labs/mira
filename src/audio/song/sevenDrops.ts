/** Seven Drops, the original Water Jar pulse (#1101). Room time chooses
 * the performance. The synth and both hands read the same sample offsets. */
export const rate = 48000, duration = 26.8
export interface Stroke {
  player: number
  beat: number
  type: 'Rib' | 'Palm' | 'Tap'
  start: number
  f: number
  force: number
  hold: number
}

export function stream(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2147483648 - 1
  }
}

function pulse() {
  const hits: Stroke[] = []
  const rib = stream(1173), hand = stream(1173), offset = stream(1101)
  const notes = [440, 523.3, 587.3, 440, 392, 349.2, 293.7]
  const at = [0, 1, 1.5, 3, 4, 5, 5.5]
  const weight = [.88, .72, 1, .75, .88, .64, .97]
  const backing = [.57, .27, .45, .24, .54, .26, .42, .21]
  function hit(beat: number, player: number, type: Stroke['type'], f: number, level: number, hold: number) {
    const lean = type === 'Rib' ? .004 * rib() : .003 * offset()
    const start = Math.round((.14 + beat * 60 / 72 + lean) * rate)
    const force = level * (1 + .046 * (type === 'Rib' ? rib() : hand()))
    hits.push({ player, beat, type, start, f, force, hold })
  }
  for (const [pass, count] of [3, 5, 7, 7].entries()) {
    const base = pass * 8
    for (let j = 0; j < count; j++) {
      hit(base + at[j], j + 1, 'Rib', notes[j], weight[j] * [.78, .86, .94, 1.09][pass], j === 6 ? 1.06 : 1)
    }
    // The study kept the first rib take, with eight random draws for
    // the discarded palm track between its later phrases.
    if (pass) for (let i = 0; i < 8; i++) rib()
    for (const [i, level] of backing.entries()) {
      const beat = base + i
      const force = level * [.73, .85, .96, 1.08][pass] * (beat === 31 ? .45 : 1)
      hit(beat, Math.min(i + 1, count), i % 2 ? 'Tap' : 'Palm', i % 2 ? 0 : 146.83, force, beat === 30 ? 3.3 : 1)
    }
  }
  return hits.sort((a, b) => a.beat - b.beat || a.player - b.player)
}

export const strokes = pulse()

export interface Circle { x: number; y: number; z: number; start: number }
export const dropStage = { circle: undefined as Circle | undefined }
