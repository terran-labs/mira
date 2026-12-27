/**
 * The ground's shader with fewer places sharing one number (#819, `gfx.ownNumbers`, ?ownNumbers=1).
 *
 * A Pixel 11 Pro builds the ground's fragment shader about a second sooner when equal numbers in its main function stop
 * being equal, though it does the same work. Why is the phone driver's own business. Moving only colours and the edges of
 * a `smoothstep` won nothing there (25 December 2026): the second sits in the numbers that scale, add and compare. So a
 * number written in many places is moved to a neighbouring 32-bit number in some of them, never by more than MOST of
 * itself. A number that scales a position then shifts its pattern by a centimetre at the edge of the world, two kilometres
 * out, and one that weighs a colour changes it by far less than a screen can show.
 *
 * What keeps so small a step from ever being more than that:
 *  - every helper function stays as three wrote it, digit for digit: the noise, the hashes, the light, the air;
 *  - so does every number inside a root, a power, a logarithm or an inverse angle, where a hair below nought is no number,
 *    and every number on a line that works out what goes into one;
 *  - so does every number of LARGE or more: those stretch a fraction into a random one, and a step would be another draw;
 *  - one threshold on one value stays one number, wherever that value is compared with it or it is taken from that value:
 *    a point can not fall between two branches that used to meet, nor go below nought behind a test that ruled it out;
 *  - the same sum written twice keeps the same numbers in both, so a compiler can still do it once, and so do two lines
 *    of one shape, which is how a slope is worked out from one pattern read at two places.
 *
 * The same text in gives the same text out, on every visit: a browser that kept the built shader finds it again.
 */

/** The most a number may move, as a share of itself. */
export const MOST = 5e-6
/** From here up a number is left alone. */
export const LARGE = 20
/** Edges of a smoothstep closer together than this share of themselves are left alone. */
const CLOSE = 0.01

const NUMBER = /(?<![\w.])\d+\.\d+(?![\dheEf.])/g
const TOKEN = /([\w<>]*)\(|\)|(?<![\w.])\d+\.\d+(?![\dheEf.])/g
const NAMED = /\b(node(?:Var|Const|Varying|Uniform))\d+\b/g
/** No number inside one of these, however deep. */
const EXACT = /^(?:sqrt|inverseSqrt|pow|log2?|acos|asin|acosh|atanh)$/
const EXACT_CALL = /\b(?:sqrt|inverseSqrt|pow|log2?|acos|asin|acosh|atanh)\(/g
const SETS = /^\s*(?:(?:let|var|const)\s+)?(node\w+)\b[^=(]*=(?!=)/
/** What a sum or a comparison is made of, with the number and its sign cut out. */
const BESIDE = /^\(\s*-?\s*#\s*(?:[-+]|[<>]=?|[=!]=)\s*(.+?)\s*\)$|^\(\s*(.+?)\s*(?:[-+]|[<>]=?|[=!]=)\s*-?\s*#\s*\)$/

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
  const main = code.slice(from).split('\n')
  /** The bracket that opens with the function `head` at `at`, and all that is in it. */
  const whole = (text: string, head: string, at: number): string => {
    let end = at + head.length + 1
    for (let depth = 1; depth && end < text.length; end++) { if (text[end] === '(') depth++; else if (text[end] === ')') depth-- }
    return text.slice(at, end)
  }
  /** What goes into a root, a power, a logarithm or an inverse angle, by name. */
  const rooted = new Set<string>()
  for (const text of main) for (const call of text.matchAll(EXACT_CALL)) for (const [name] of whole(text, call[0].slice(0, -1), call.index).matchAll(NAMED)) rooted.add(name)
  /** What each sum, threshold and shape of line was given the first time. */
  const given = new Map<string, string>()

  const line = (text: string): string => {
    if (!/\.\d\d/.test(text) || rooted.has(SETS.exec(text)?.[1] ?? '')) return text
    const open: { head: string; at: number }[] = [], shape = text.replace(NAMED, '$1')
    let out = '', done = 0, exact = 0, nth = 0
    for (const match of text.matchAll(TOKEN)) {
      const [token, head] = match, at = match.index
      if (head !== undefined) { open.push({ head, at }); if (EXACT.test(head)) exact++; continue }
      if (token === ')') { if (EXACT.test(open.pop()?.head ?? '')) exact--; continue }
      nth++
      // Only numbers with two digits or more behind the point: those are the ones that repeat, and 0.0, 0.5 and 1.0 are often meant exactly.
      if (exact || !/\.\d\d/.test(token) || +token === 0 || +token >= LARGE || uses.get(bitsOf(token))! < 2) continue
      // The bracket the number stands in, or the one round it where that holds nothing but numbers.
      let k = open.length - 1
      const inner = k >= 0 ? whole(text, open[k].head, open[k].at) : text
      let sum = inner
      while (k > 0 && !/[a-z_]\w*(?![\w<(])/i.test(sum.slice(open[k].head.length))) sum = (k--, whole(text, open[k].head, open[k].at))
      const start = k >= 0 ? open[k].at : 0
      if (open[k]?.head === 'smoothstep') {
        const edges = /^smoothstep\( (-?\d+\.\d+), (-?\d+\.\d+),/.exec(sum)
        if (edges && Math.abs(+edges[1] - +edges[2]) < CLOSE * Math.max(Math.abs(+edges[1]), Math.abs(+edges[2]))) continue
      }
      // A number spread over a vector stands beside what that vector stands beside.
      const spread = /^vec[234]<\w+>$/.test(open[open.length - 1]?.head ?? '') && /^[^(]*\( -?[\d.]+ \)$/.test(inner), round = open[open.length - (spread ? 2 : 1)]
      const place = spread ? { at: open[open.length - 1].at, size: inner.length } : { at, size: token.length }, bracket = round && !round.head ? whole(text, '', round.at) : ''
      const beside = bracket && BESIDE.exec(`${bracket.slice(0, place.at - round.at)}#${bracket.slice(place.at - round.at + place.size)}`)
      const keys = [...(beside ? [`beside ${beside[1] ?? beside[2]} | ${token}`] : []), `sum ${sum} | ${at - start}`, `line ${shape} | ${nth}`]
      const found = keys.map((key) => given.get(key)).find((value) => value !== undefined) ?? own(token)
      for (const key of keys) if (!given.has(key)) given.set(key, found)
      out += text.slice(done, at) + found
      done = at + token.length
    }
    return out + text.slice(done)
  }
  return code.slice(0, from) + main.map(line).join('\n')
}

/** The change as the shader cache takes it: the ground's fragment stage and nothing else. */
export const groundOwnNumbers = (code: string, stage: string | undefined, name: string | undefined): string =>
  stage === 'fragment' && name === 'terrain' ? ownNumbers(code) : code
