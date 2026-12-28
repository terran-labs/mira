/**
 * The sky's shader with its working variables inside its main function (#1477, ?skyVars=0 leaves them where three writes them).
 *
 * Three declares every variable of a shader outside all functions, as WGSL's `var<private>`. A Pixel 11 Pro takes 1.92 s to
 * build Fire's sky that way and 0.90 s with the same variables declared inside `main` (28 December 2026, both rounds of two).
 * Why is the phone driver's own business: the other 113 shaders of that landing, many with more such variables, gained
 * nothing together, so only the sky is written this way.
 *
 * It works out the same picture: both kinds of variable start at zero for every pixel, and one that any other function
 * names stays outside, where that function finds it.
 */
const HOME = /^[ \t]*var<private>[ \t]+(\w+)[ \t]*:[ \t]*([^;=\n]+);[ \t]*$/gm
const MAIN = /@fragment\s+fn\s+main\s*\([^{}]*\{/

/** The fragment stage `code` with the variables only `main` names declared in it. Any other text comes back as it was. */
export function mainOwnVariables(code: string): string {
  const main = MAIN.exec(code)
  if (!main) return code
  const open = main.index + main[0].length, before = code.slice(0, open), names = new Map<string, number>(), own: string[] = []
  for (const [name] of before.matchAll(/\b[A-Za-z_]\w*\b/g)) names.set(name, (names.get(name) ?? 0) + 1)
  const kept = before.replace(HOME, (line, name: string, type: string) => {
    if (names.get(name) !== 1) return line
    own.push(`\tvar ${name} : ${type.trim()};`)
    return ''
  })
  return own.length ? `${kept}\n${own.join('\n')}\n${code.slice(open)}` : code
}

/** For the module cache: the sky's fragment stage only. */
export const skyOwnVariables = (code: string, stage?: string, name?: string): string =>
  stage === 'fragment' && name === 'sky-dome' ? mainOwnVariables(code) : code
