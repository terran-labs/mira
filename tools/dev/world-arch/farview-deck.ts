/**
 * World arch (#993): where the ways off a far arch's deck end in the picture, and where the stone's own end.
 *
 *   npx tsx tools/dev/world-arch/farview-deck.ts [recipe:seed[+metres][:bases] ...]
 *
 * `+20` raises that world's sea by 20 m before its arch is placed, as a room can; `:0` leaves out the space bases,
 * as a world somebody makes has none. With no arguments: the seven destinations and one more Fire at their own seas,
 * then the first world found whose arch stands wet with a shore in reach of both its causeways. At their own seas none has
 * been found wet. A WET line names that world, so it can be asked for again without the search.
 *
 * Both are walked by the same functions (contract.ts `archShore`, `archRampRun`): the stone over the world's own
 * ground, the picture over its copy of it, points 4 m apart. The picture's ground is also held down beside the deck,
 * so that no dune lies across it, and comes back to its height by the ramp's foot (farMesh.ts `heldUnderDeck`).
 * A WAY line for each end gives metres out from the opening and up from its sill, the picture's and the stone's; then
 * the gap under the foot, the worst across its width: above nought it stands clear of the ground, below it is buried.
 * A DECK line gives the highest the picture's ground comes under the deck, up from the sill: above nought it shows.
 * No picture and no browser. It generates each world twice, and up to 56 to find the wet one (two minutes at most):
 * run it on a build machine, not beside somebody at work.
 */
import { worldLavaAltitude } from '../../../shared/params'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { archWorldSea, archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { archGroundOf, archSite, archSillY } from '../../../src/world/arch/archLayout'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, archRampRun, archShore, type ArchDestination, type ArchSite } from '../../../src/world/arch/contract'
import { buildFarDeck, buildFarFineMesh, type FarMesh } from '../../../src/world/arch/farMesh'
import { buildFarWorld, FAR_FINE_CELL, FAR_FINE_SIDE, FAR_WORLD_CELLS, farHeightAt } from '../../../src/world/arch/farWorld'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../../src/world/planetRecipes'
import { generateTerrain, type TerrainData } from '../../../src/world/terrain/generate'
import { isLandlocked } from '../../../src/world/terrain/settings'

const groundOf = (dest: ArchDestination): TerrainData => asPlayed(generateTerrain(dest.seed, archWorldSettings(dest)))
const siteOn = (real: TerrainData, dest: ArchDestination, raised: number): ArchSite => {
  const { level, frozen } = archWorldSea(dest)
  return archSite(archGroundOf(real, { level: Math.min(worldLavaAltitude.def.max ?? Infinity, level + raised), frozen }), dest.recipe, dest.seed)
}
/** Heights over a site's sill of some ground, at metres right and out in the arch's own frame. */
const over = (site: ArchSite, heightAt: (x: number, z: number) => number) => {
  const { p, n } = site.pose, sill = archSillY(site)
  return (right: number, out: number): number => heightAt(p[0] + n[2] * right + n[0] * out, p[2] - n[0] * right + n[2] * out) - sill
}

/** The height of the finer ring's triangles as they are drawn, which part from its points by as much as the ground bends in 4 m. */
function drawnHeight(fine: FarMesh, x: number, z: number): number {
  const s = FAR_FINE_SIDE, half = (s - 1) / 2, gx = x / FAR_FINE_CELL + half, gz = z / FAR_FINE_CELL + half
  const ix = Math.min(s - 2, Math.max(0, Math.floor(gx))), iz = Math.min(s - 2, Math.max(0, Math.floor(gz))), fx = gx - ix, fz = gz - iz
  const y = (i: number, j: number): number => fine.positions[((iz + j) * s + ix + i) * 3 + 1], b = y(1, 0), c = y(0, 1)
  if (fx + fz <= 1) { const a = y(0, 0); return a + (b - a) * fx + (c - a) * fz }
  const d = y(1, 1)
  return d + (c - d) * (1 - fx) + (b - d) * (1 - fz)
}

function measure(text: string, dest: ArchDestination, raised: number): void {
  const real = groundOf(dest), far = buildFarWorld(dest, undefined, FAR_WORLD_CELLS, raised ? siteOn(real, dest, raised) : undefined), { site } = far, { p } = site.pose
  const deck = buildFarDeck(far, site), fine = buildFarFineMesh(far, p[0], p[2], site), wet = site.wet ? 'wet' : 'dry'
  const own = over(site, (x, z) => farHeightAt(real, x, z)), drawn = over(site, (x, z) => drawnHeight(fine, x - p[0], z - p[2]))
  for (const dir of [1, -1] as const) {
    const deckEnd = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK, causeway = site.wet, shore = causeway ? archShore(deckEnd, out => own(0, dir * out)) : deckEnd
    const { length, end } = archRampRun(out => own(0, dir * (shore + out))), stone = [shore + length, end]
    // The farthest row on top of the picture's own way, and half its width.
    let foot = [0, 0], half = 0
    for (let i = 0; i < deck.local.length; i += 3) if (deck.normals[i + 1] > 0.6 && deck.local[i + 2] * dir > foot[0]) foot = [deck.local[i + 2] * dir, deck.local[i + 1]]
    for (let i = 0; i < deck.local.length; i += 3) if (deck.normals[i + 1] > 0.6 && Math.abs(deck.local[i + 2] * dir - foot[0]) < 1e-3) half = Math.max(half, Math.abs(deck.local[i]))
    const gap = ([out, up]: number[], ground: (right: number, out: number) => number): string => Math.max(...[-4, -3, -2, -1, 0, 1, 2, 3, 4].map(k => up - ground((half * k) / 4, dir * out))).toFixed(2)
    const say = ([out, up]: number[]): string => `${out.toFixed(2)} m out at ${up.toFixed(2)}`
    const ashore = causeway ? `, a causeway ${own(0, dir * shore) > -1 ? `ashore ${shore} m out` : 'with no shore in reach'}` : ''
    console.log(`WAY ${text}, ${wet}, ${dir > 0 ? 'front' : 'back'}${ashore}: the picture's ends ${say(foot)}, the stone's ${say(stone)}: ${(foot[0] - stone[0]).toFixed(2)} m and ${(foot[1] - stone[1]).toFixed(2)} m apart; gap under the foot ${gap(foot, drawn)} in the picture, ${gap(stone, own)} at the stone`)
  }
  let top = -Infinity
  for (let right = -ARCH_DECK_HALF_WIDTH; right <= ARCH_DECK_HALF_WIDTH; right += 0.5) for (let out = -ARCH_DECK_BACK; out <= ARCH_DECK_FRONT; out += 0.5) top = Math.max(top, drawn(right, out))
  console.log(`DECK ${text}, ${wet}: the picture's ground under the deck comes to ${top.toFixed(2)} m from the sill${top > 0 ? ', THROUGH IT' : ''}`)
}

/** The first world whose arch stands wet with a shore in reach at both ends, its sea raised 20 m or 40: made without bases, seed by seed. */
function firstWet(seconds: number): string | null {
  const until = performance.now() + seconds * 1000
  let worlds = 0
  for (let i = 0; i < 8; i++) for (const { id } of PLANETS) {
    const dest = { recipe: id, seed: i === 0 ? canonicalSeed(id) : i, spaceBases: 0 }, settings = archWorldSettings(dest)
    // Ice and dry ground have no open sea to stand in, however high it is set.
    if (LOBBY_ORBIT_HIDDEN.has(id) || archWorldSea(dest).frozen || settings.dry > 0 || isLandlocked(settings)) continue
    if (performance.now() > until) { console.log(`WET none found in ${seconds} s, ${worlds} worlds looked at`); return null }
    const real = groundOf(dest)
    worlds++
    for (const raised of [20, 40]) {
      const site = siteOn(real, dest, raised), own = over(site, (x, z) => farHeightAt(real, x, z))
      if (site.wet && own(0, archShore(ARCH_DECK_FRONT, out => own(0, out))) > -1 && own(0, -archShore(ARCH_DECK_BACK, out => own(0, -out))) > -1) { const text = `${id}:${dest.seed}+${raised}:0`; console.log(`WET ${text} is the first with a shore in reach, ${worlds} worlds looked at`); return text }
    }
  }
  console.log(`WET none found, ${worlds} worlds looked at`)
  return null
}

function run(text: string): void {
  const [, recipe, seed, raised, bases] = /^([a-z]+):(\d+)(?:\+(\d+))?(?::(\d+))?$/.exec(text) ?? []
  if (!recipe) throw new Error(`${text}: give a world as recipe:seed, recipe:seed+metres or recipe:seed+metres:bases`)
  measure(text, { recipe, seed: Number(seed), ...(bases === undefined ? {} : { spaceBases: Number(bases) }) }, Number(raised ?? 0))
}

const asked = process.argv.slice(2)
for (const text of asked.length > 0 ? asked : [...['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp'].map(name => `${name}:${canonicalSeed(name)}`), 'volcanic:982014']) run(text)
if (asked.length === 0) { const wet = firstWet(120); if (wet) run(wet) }
