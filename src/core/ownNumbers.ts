/**
 * The ground's shader with fewer places sharing one number (#819, `gfx.ownNumbers`, ?ownNumbers=1).
 *
 * On a Pixel 11 Pro the ground's fragment shader builds in 3.2 seconds, and in 2.2 when equal numbers in it stop being
 * equal, though it does the same work. Why is the phone driver's own business. So a number written in many places is
 * moved to a neighbouring 32-bit number in some of them, never by more than MOST of itself.
 *
 * Only two kinds of number are moved, because there so small a step can only be a step in brightness far below what a
 * screen shows:
 *  - both edges of a `smoothstep`, where both are written out;
 *  - a colour written out in full, standing alone as an end of a `mix` or as the floor in a `max`.
 * Everything else stays as it is, digit for digit: every helper function (the noise, the hashes, the light, the air), and
 * in the main function every number that multiplies, adds, compares or weighs. A step in a number that scales a position
 * is another pattern some hundred metres out, and one that is added up may turn a root or a power into no number at all.
 *
 * The same `smoothstep` worked out twice keeps the same numbers in both, so a compiler can still do it once.
 *
 * The same text in gives the same text out, on every visit: a browser that kept the built shader finds it again.
 */

/** The most a number may move, as a share of itself. */
export const MOST = 5e-6
/** Edges closer together than this share of themselves are left alone. */
const CLOSE = 0.01

const NUMBER = /(?<![\w.])\d+\.\d+(?![\dheEf.])/g
const N = String.raw`-?\d+\.\d+`
/** A call that opens, a colour written out in full, a bracket that closes, or a comma. */
const PIECE = new RegExp(String.raw`(vec3<f32>\( ${N}, ${N}, ${N} \))|([\w<>]*)\(|\)|,`, 'g')
const EDGES = new RegExp(String.raw` (${N}), (${N}),`, 'y')

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer)
const bitsOf = (text: string): number => { f32[0] = +text; return u32[0] }

/** The fragment stage `code` with a number of its own in each place that may have one. */
export function ownNumbers(code: string): string {
  const from = code.indexOf('@fragment')
  if (from < 0) return code
  const uses = new Map<number, number>()
  for (const [text] of code.matchAll(NUMBER)) { const bits = bitsOf(text); uses.set(bits, (uses.get(bits) ?? 0) + 1) }

  /** The nearest number nobody uses, up and down by turns; the same one where there is none within MOST. */
  const own = (text: string): string => {
    const bits = bitsOf(text), value = f32[0]
    // Only numbers with two digits or more behind the point: those are the ones that repeat, and 0.0, 0.5 and 1.0 are often meant exactly.
    if (!/\.\d\d/.test(text) || uses.get(bits)! < 2 || value === 0) return text
    for (let step = 1; ; step++) for (const to of [bits + step, bits - step]) {
      u32[0] = to
      const next = f32[0], share = Math.abs(next / value - 1)
      if (share > MOST) return text
      if (uses.has(to)) continue
      // Nine digits name one 32-bit number. A very small one would be written with an exponent: leave it.
      const written = String(+next.toPrecision(9))
      if (!/^\d+\.\d+$/.test(written) || bitsOf(written) !== to) return text
      uses.set(to, 1)
      return written
    }
  }
  const moved = (piece: string): string => piece.replace(NUMBER, own)

  const main = code.slice(from), calls: { head: string; at: number }[] = [], once = new Map<string, string>()
  let out = code.slice(0, from), done = 0, match: RegExpExecArray | null
  const put = (at: number, length: number, text: string): void => { out += main.slice(done, at) + text; done = at + length }
  PIECE.lastIndex = 0
  while ((match = PIECE.exec(main))) {
    const [text, colour, head] = match, { index } = match, end = index + text.length
    if (colour) {
      const { head: call } = calls[calls.length - 1] ?? { head: '' }
      const alone = /[(,] $/.test(main.slice(index - 2, index)) && /^(?:,| \))/.test(main.slice(end, end + 2))
      if (alone && (call === 'mix' || call === 'max')) put(index, text.length, moved(text))
    } else if (head !== undefined) {
      calls.push({ head, at: index })
      if (head !== 'smoothstep') continue
      EDGES.lastIndex = end
      const edges = EDGES.exec(main)
      if (!edges || Math.abs(+edges[1] - +edges[2]) < CLOSE * Math.max(Math.abs(+edges[1]), Math.abs(+edges[2]))) continue
      let close = end, depth = 1
      while (depth && close < main.length) { const c = main[close++]; if (c === '(') depth++; else if (c === ')') depth-- }
      const call = main.slice(index, close)
      let numbers = once.get(call)
      if (numbers === undefined) once.set(call, numbers = moved(edges[0]))
      put(end, edges[0].length, numbers)
    } else if (text === ')') calls.pop()
  }
  return out + main.slice(done)
}

/** The change as the shader cache takes it: the ground's fragment stage and nothing else. */
export const groundOwnNumbers = (code: string, stage: string | undefined, name: string | undefined): string =>
  stage === 'fragment' && name === 'terrain' ? ownNumbers(code) : code
