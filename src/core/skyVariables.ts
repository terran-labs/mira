/**
 * The sky's shader with its working variables inside its main function (#1477, ?skyVars=0 leaves them where three writes them).
 *
 * Three declares every variable of a shader outside all functions, as WGSL's `var<private>`. With some texts of the sky a
 * Pixel 11 Pro then takes a second longer to build it: Fire's sky of v26.12.2800 1.92 s against 0.90 s with the same
 * variables declared inside `main`, the lenticular anvil's 2.02 s against 0.87 s. The other skies build equally fast both
 * ways, the two that Fire picks today among them (28 December 2026, two rounds each). What sets the slow texts apart is not
 * known, so every sky is written this way, as insurance against that second coming back with a small change. Fire's other
 * 113 shaders gained nothing together and the ground lost 0.1 s, so they stay as three writes them.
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
