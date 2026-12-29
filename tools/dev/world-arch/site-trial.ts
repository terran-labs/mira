// Compare against the shipped search, without adding switches to the game or maintaining a second scorer.
// Load an isolated copy beside the real module. Only candidate admission changes. Fail on source drift.
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import type { ArchGround, ArchSiteSearch } from '../../../src/world/arch/archLayout'
import { ARCH_DECK_FRONT, ARCH_DECK_BACK, ARCH_DECK_HALF_WIDTH } from '../../../src/world/arch/contract'

const source = new URL('../../../src/world/arch/archLayout.ts', import.meta.url)
const virtual = new URL('siteTrial.mjs', source).href
let code = readFileSync(source, 'utf8')
function edit(marker: string, replacement: string) {
  if (code.split(marker).length !== 2) throw Error('Review the placement trial at ' + marker)
  code = code.replace(marker, replacement)
}
edit('for (const stage of STAGES) {', `for (const stage of (forward ? [
  { pass: 0, near: ARCH_NEAR, far: ARCH_FAR },
  { pass: 1, near: ARCH_NEAR, far: ARCH_FAR },
  { pass: 2, near: ARCH_NEAR, far: ARCH_FAR },
] : STAGES)) {`)
edit('const tie = hash32(salt, ix, iz)', `if (forward && -(toX * faceX + toZ * faceZ) < dist / 2) continue
        if (omit && wrapCoord(x, size) === omit[0] && wrapCoord(z, size) === omit[2]) continue
        const tie = hash32(salt, ix, iz)`)
// Wet pass 2 already walks both shores. Also check the actual feet, including on a relaxed dry pass.
edit('if (score < best.score) Object.assign(best, trial)', `if (score < best.score && (!forward || feetDry(ground, trial))) Object.assign(best, trial)`)
edit('if (!found) {', 'if (!found && (forward || omit)) return null; if (!found) {')
code += `
let forward = false, omit
function feetDry(g, t) {
  for (const sign of [1, -1]) {
    const deck = sign > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
    const dx = sign * t.nx, dz = sign * t.nz
    const over = d => g.heightAt(t.x + d * dx, t.z + d * dz) - t.sill
    const foot = t.wet ? archCausewayFoot(deck, over) : deck + archRampRun(d => over(deck + d)).length
    if (Number.isFinite(g.liquidAt(t.x + dx * foot, t.z + dz * foot))) return false
  }
  return true
}
import { archRampRun } from './contract'
export function probe(g, recipe, seed, mode, skip) {
  forward = mode === 'forward'
  omit = skip
  return archSiteSearch(g, recipe, seed)
}`
const hook = registerHooks({
  resolve(spec, ctx, next) {
    return spec === virtual ? { url: virtual, shortCircuit: true } : next(spec, ctx)
  },
  load(url, ctx, next) {
    return url === virtual ? { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(code, { mode: 'transform' }) } : next(url, ctx)
  },
})
export const probe: (g: ArchGround, recipe: string, seed: number, mode: 'forward' | 'next' | 'control',
  skip?: readonly number[]) => ArchSiteSearch | null = (await import(virtual)).probe
hook.deregister()

export const round = (n: number) => +n.toFixed(2)
export function describe(g: ArchGround, result: ArchSiteSearch) {
  const { dirX, dirZ, distance, site, pass, shows } = result
  const bearing = Math.atan2(dirX, -dirZ) + g.landing.heading
  const turn = round(Math.atan2(Math.sin(bearing), Math.cos(bearing)) * 180 / Math.PI)
  const { p, n } = site.pose, cause = site.causeways
  let depth = 0
  // Same 25 deck samples as consider().
  for (let i = -2; i <= 2; i++) for (let j = 0; j <= 4; j++) {
    const u = i * ARCH_DECK_HALF_WIDTH / 2, v = -ARCH_DECK_BACK + j * (ARCH_DECK_FRONT + ARCH_DECK_BACK) / 4
    const x = p[0] - n[2] * u + n[0] * v, z = p[2] + n[0] * u + n[2] * v
    depth = Math.max(depth, g.liquidAt(x, z) - g.heightAt(x, z))
  }
  return { distance: round(distance), turn, depth: round(depth), front: cause ? round(cause.front - ARCH_DECK_FRONT) : 0,
    back: cause ? round(cause.back - ARCH_DECK_BACK) : 0, pass, shows: round(shows) }
}

// Warm each path once, then report median CPU wall time. Exclude world generation and all diagnostics.
export function time<T>(run: () => T) {
  const result = run(), times: number[] = []
  for (let i = 0; i < 3; i++) {
    const start = performance.now()
    run()
    times.push(performance.now() - start)
  }
  return { result, ms: +times.sort((a, b) => a - b)[1].toFixed(3) }
}
