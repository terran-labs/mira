/**
 * World arch (#993): the far world's trees, into the same mesh as its bases (`farStanding.ts`).
 *
 * The plants are the ones the generator planted (`terrain/forest.ts` `data.trees`): each stands
 * where it stands in that world, at its own size and turn, with the arch's own clearing left open
 * as the game leaves it, and none that the ground hides from the doorway. Nearest the way through first, in three plain shapes: boughs near, a few
 * skirts farther, and a cone or a crown for the ones that only roughen a skyline.
 *
 * Left out: the plants the game grows by other systems (the desert's and the marsh's own flora,
 * ferns, grass, reeds), and leaf by leaf detail, which the mesh's shader stands in for.
 *
 * Pure: no three.js.
 */
import { wrapDelta } from '../../../shared/wrap'
import { sierraForestActive, SIERRA_CROWN_HEIGHT } from '../terrain/forestLayout'
import { willowLeanYaw } from '../terrain/conifers/riparianPlanting'
import { SPECIES, TREE_STRIDE, plantSpread } from '../terrain/forest'
import { REDWOOD_LOG, REDWOOD_STUMP, logHeading } from '../terrain/forestKinds'
import type { TerrainData } from '../terrain/generate'
import { hash2 } from '../terrain/noise'
import { inArchClearing } from './archClearing'
import { ARCH_OPENING_HEIGHT, type ArchSite } from './contract'
import { FAR_SURFACE, type FarStandingBuilder, type FarTint } from './farStanding'

/** How far from the arch a plant is drawn, metres, and how many: in boughs, in skirts, and in all. */
const REACH = 500, NEAR = 80, MIDDLE = 420, MOST = 2600
/** The skyline is measured in this many directions, every so many metres out. */
const BEARINGS = 256, STEP = 8
/** The look whose cacti and palms the game draws as its own flora instead (trees.ts). */
const LOOK_DESERT = 1
/** Past this the game draws no fallen log and no stump, metres (coniferVariants.ts `meshOnly`). */
const LYING_REACH = 120
/** Metres tall at scale 1, for the ones far from a tree's 20 m. */
const TALL: Record<number, number> = {
  [SPECIES.bush]: 1.5, [SPECIES.crystal]: 2.8, [SPECIES.snag]: 6.5, [SPECIES.cactus]: 5.8, [SPECIES.willow]: 10.2,
  [SPECIES.redwood]: 61.3, [SPECIES.redwoodYoung]: 61.3, [SPECIES.redwoodLog]: 3.3, [SPECIES.redwoodStump]: 2.4,
}
/** How tall a plant is drawn at scale 1, metres. */
export const farPlantHeight = (species: number): number => TALL[species] ?? 20
/** Metres a plant's foot is sunk at scale 1 (trees.ts `FOOT_SINK`). */
const SINK: Record<number, number> = {
  [SPECIES.bush]: 0.1, [SPECIES.crystal]: 0.1, [SPECIES.snag]: 0.2, [SPECIES.cactus]: 0.3, [SPECIES.palm]: 0.3,
  [SPECIES.redwoodLog]: REDWOOD_LOG.sink, [SPECIES.redwoodStump]: REDWOOD_STUMP.sink,
}

type Level = 0 | 1 | 2
/** A colour as this plant wears it: its own small share lighter or darker than its kind. */
type Wear = (hex: number, surface?: number) => FarTint
const TAU = Math.PI * 2

/**
 * Whether the top of a thing at an offset from the arch clears the ground between, on a planet of
 * `radius`. Seen from the crown of the opening: every line of sight into the far world passes
 * through the opening, and what is seen from lower in it is seen from its crown too.
 */
export function overSkyline(site: ArchSite, radius: number, ground: (x: number, z: number) => number): (dx: number, dz: number, top: number) => boolean {
  const [px, , pz] = site.pose.p, eye = site.pose.p[1] + ARCH_OPENING_HEIGHT / 2, steps = Math.ceil(REACH / STEP), highest = new Float32Array(BEARINGS * steps)
  // The curve's own mapping (FarView.ts `bend`): how steeply up a height is seen, a way off along the ground.
  const rise = (d: number, y: number): number => Number.isFinite(radius) ? ((radius + y) * Math.cos(d / radius) - radius - eye) / ((radius + y) * Math.sin(d / radius)) : (y - eye) / d
  for (let b = 0; b < BEARINGS; b++) {
    const c = Math.cos(b / BEARINGS * TAU), s = Math.sin(b / BEARINGS * TAU)
    for (let k = 0, most = -Infinity; k < steps; k++) {
      const d = (k + 1) * STEP
      highest[b * steps + k] = most = Math.max(most, rise(d, ground(px + c * d, pz + s * d)))
    }
  }
  return (dx, dz, top) => {
    const d = Math.hypot(dx, dz), k = Math.floor(d / STEP) - 2
    if (k < 0) return true
    const b = Math.floor((Math.atan2(dz, dx) / TAU + 1) * BEARINGS), of = (at: number): number => highest[(at % BEARINGS) * steps + Math.min(k, steps - 1)]
    return rise(d, top) > Math.min(of(b), of(b + 1))
  }
}

/**
 * `ground` is the height the far view draws the ground at, world (x, z): no plant hangs over it.
 * Gives back where the plants stand that are in the mesh, and only those: x and z of each, exactly as
 * the generator has them. A bush too far off for its shape is not among them.
 */
export function addFarPlants(m: FarStandingBuilder, data: Pick<TerrainData, 'trees' | 'treeOriginalSlots' | 'seed' | 'settings' | 'size'>, site: ArchSite, radius: number, ground: (x: number, z: number) => number, lane?: ReadonlySet<number>): Float32Array {
  const { trees, size } = data, [px, , pz] = site.pose.p, [nx, , nz] = site.pose.n
  const desert = Math.round(data.settings.look) === LOOK_DESERT, sierra = sierraForestActive(data), shows = overSkyline(site, radius, ground)
  const picked: { i: number; x: number; z: number; rank: number }[] = []
  for (let i = 0; (i + 1) * TREE_STRIDE <= trees.length; i++) {
    const at = i * TREE_STRIDE, species = trees[at + 4]
    if (lane?.has(data.treeOriginalSlots?.[i] ?? i)) continue
    if (desert && (species === SPECIES.cactus || species === SPECIES.palm)) continue
    const x = wrapDelta(px, trees[at], size), z = wrapDelta(pz, trees[at + 2], size), far = Math.hypot(x, z)
    if (far > (lies(species) ? LYING_REACH : REACH) || inArchClearing(site, x, z, plantSpread(species)) || !shows(x, z, trees[at + 1] + farPlantHeight(species) * trees[at + 3])) continue
    // The view is out of one face or the other: what stands off to the side is seen last.
    picked.push({ i, x, z, rank: far * 2 - Math.abs(x * nx + z * nz) })
  }
  picked.sort((a, b) => a.rank - b.rank || a.i - b.i)
  const drawn: number[] = []
  // Counted as they are drawn: one that is left out as too small from here takes no other's place.
  let count = 0
  for (const { i, x, z } of picked) {
    if (count === MOST) break
    const at = i * TREE_STRIDE, scale = trees[at + 3], species = trees[at + 4]
    // The game's own turn, girth and shade for this plant (trees.ts). A log lies the way its place says, a willow leans down its bank.
    const h = hash2(data.treeOriginalSlots?.[i] ?? i, 7, data.seed), byte = (n: number): number => ((h >>> n) & 255) / 255
    const y = Math.min(trees[at + 1], ground(trees[at], trees[at + 2])) - (SINK[species] ?? 0.4) * scale
    const turn = species === SPECIES.redwoodLog ? logHeading(trees[at], trees[at + 2], data.seed) * Math.PI / 8
      : (species === SPECIES.willow ? willowLeanYaw({ heightAt: ground }, trees[at], trees[at + 2]) : undefined) ?? byte(0) * TAU
    m.place(x, y, z, turn, lies(species) ? scale : scale * (0.85 + 0.3 * byte(8)), scale)
    const shade = (0.82 + 0.34 * byte(16)) ** (1 / 2.2)
    const wear: Wear = (hex, surface = FAR_SURFACE.matt) => [(hex >> 16 & 255) * shade, (hex >> 8 & 255) * shade, (hex & 255) * shade, surface].map(v => Math.min(255, Math.round(v))) as unknown as FarTint
    const before = m.triangles
    plant(m, species, count < NEAR ? 0 : count < NEAR + MIDDLE ? 1 : 2, sierra, h, wear)
    if (m.triangles === before) continue
    drawn.push(trees[at], trees[at + 2])
    count++
  }
  return new Float32Array(drawn)
}

/** Low on the ground and cut to its collider: a fallen log and an old stump. */
const lies = (species: number): boolean => species === SPECIES.redwoodLog || species === SPECIES.redwoodStump

function plant(m: FarStandingBuilder, species: number, level: Level, sierra: boolean, h: number, wear: Wear): void {
  switch (species) {
    case SPECIES.alpineFir: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.fir : 15.8, 4.45, 0.52, sierra, h, wear); break
    case SPECIES.alpineHemlock: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.hemlock : 13.8, 4.8, 0.58, sierra, h, wear); break
    case SPECIES.alpineKrum: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.krum : 7.6, 4.2, 0.35, sierra, h, wear); break
    case SPECIES.conifer: conifer(m, level, 11.2, 2.9, 0.42, sierra, h, wear); break
    // One of the game's three giants has lost its top: `h` says which one this is (coniferVariants.ts).
    case SPECIES.redwood: bole(m, level, (h >>> 23) % 3 === 0 ? { ...REDWOOD, top: 57.5 } : REDWOOD, h, wear); break
    case SPECIES.redwoodYoung: bole(m, level, REDWOOD_YOUNG, h, wear); break
    case SPECIES.alpinePine: bole(m, level, PINE, h, wear); break
    case SPECIES.broadleaf: round(m, level, BROADLEAF, h, wear); break
    case SPECIES.aspen: round(m, level, ASPEN, h, wear); break
    case SPECIES.cottonwood: round(m, level, COTTONWOOD, h, wear); break
    case SPECIES.willow: willow(m, level, h, wear); break
    case SPECIES.redwoodLog: log(m, level, wear); break
    case SPECIES.redwoodStump: {
      // Bark up the outside, a pale torn lip, and the burnt hollow inside it.
      const rows = level === 2 ? STUMP.filter((_, j) => j % 2 === 0) : STUMP
      m.lathe(share => wear(rows[Math.round(share * (rows.length - 1))][2]), 0, 0, rows.map(([y, r]): [number, number] => [y, r]), level === 0 ? 9 : level === 1 ? 6 : 4)
      break
    }
    case SPECIES.bush: if (level < 2) m.lathe(rising(wear, 0x35552a, 0x5f7f3a), 0, 0, [[-0.2, 1], [0.7, 1.25], [1.25, 0.8], [1.5, 0]], 6); break
    case SPECIES.palm: palm(m, level, wear); break
    case SPECIES.cactus: {
      const skin = rising(wear, 0x3f6a33, 0x6a9a48, FAR_SURFACE.matt)
      m.lathe(skin, 0, 0, [[-0.3, 0.42], [4.8, 0.36], [5.4, 0]], 6)
      if (level < 2) for (const [x, low, high] of [[1.05, 2, 3.7], [-0.85, 2.9, 4.1]]) {
        m.addBeam(wear(0x3f6a33), [0, low, 0], [x, low + 0.1, 0], 0.24)
        m.lathe(skin, x, 0, [[low, 0.24], [high, 0.2], [high + 0.2, 0]], 5)
      }
      break
    }
    case SPECIES.snag:
      m.lathe(rising(wear, 0x1c1714, 0x4a423c, FAR_SURFACE.matt), 0, 0, [[-0.5, 0.75], [0.6, 0.48], [6.2, 0.12]], level === 0 ? 6 : 4)
      if (level < 2) { m.addBeam(wear(0x2c2621), [0, 3, 0], [1.5, 4.4, 0.3], 0.1); m.addBeam(wear(0x2c2621), [0, 4.2, 0], [-1.1, 5.3, -0.6], 0.08) }
      break
    case SPECIES.crystal:
      for (const [x, z, tall, r, lean] of level < 2 ? [[0, 0, 2.6, 0.42, 0.15], [0.5, 0.2, 1.6, 0.3, 0.8], [-0.4, -0.1, 1.3, 0.26, -0.6]] : [[0, 0, 2.6, 0.5, 0.15]]) {
        m.lathe(rising(wear, 0x0f5a5c, 0x7ff8ee, FAR_SURFACE.glow), x, z, [[-0.3, r], [tall * 0.7, r * 0.9], [tall, 0]], 4, lean)
      }
      break
  }
}

/** Dark at the foot of a crown and lighter up it, where the sky reaches. */
const rising = (wear: Wear, low: number, high: number, surface: number = FAR_SURFACE.leaf) => (share: number): FarTint => blend(wear(low, surface), wear(high, surface), share)
const blend = (a: FarTint, b: FarTint, t: number): FarTint => [Math.round(a[0] + (b[0] - a[0]) * t), Math.round(a[1] + (b[1] - a[1]) * t), Math.round(a[2] + (b[2] - a[2]) * t), a[3]]

/** A conifer `height` tall at scale 1: ragged skirts of boughs round a stem, dark within and light at their tips. */
function conifer(m: FarStandingBuilder, level: Level, height: number, radius: number, stem: number, sierra: boolean, h: number, wear: Wear): void {
  const dark = wear(sierra ? 0x2d5133 : 0x25412c, FAR_SURFACE.leaf), light = wear(sierra ? 0x5a8f4e : 0x4e6b43, FAR_SURFACE.leaf), foot = height * 0.07
  if (level === 2) { m.lathe(share => blend(dark, light, 0.3 + share * 0.4), 0, 0, [[foot, radius * 0.78], [height, 0]], 5); return }
  m.lathe(wear(0x594938), 0, 0, [[-0.5, stem * 1.4], [height * (level === 0 ? 0.85 : 0.3), stem * 0.3]], level === 0 ? 6 : 4)
  skirts(m, level, foot, height, t => radius * (1 - t) ** 0.8, dark, light, h)
}

/** Ragged skirts of boughs from `foot` up to `height`, each as wide as `reach` says at its share of the way: dark within and light at their tips. */
function skirts(m: FarStandingBuilder, level: Level, foot: number, height: number, reach: (share: number) => number, dark: FarTint, light: FarTint, h: number): void {
  const count = level === 0 ? 8 : 4, tips = level === 0 ? 7 : 5
  for (let k = 0; k < count; k++) {
    const t = k / count, roll = (i: number): number => (hash2(i, k, h) & 255) / 255
    const out = reach(t), edge = foot + (height - foot) * t, top = Math.min(height, edge + (height - foot) / count * 1.75)
    const middle = m.vertex([0, top, 0], [0, 1, 0], blend(dark, light, 0.25)), ring: number[] = []
    for (let i = 0; i < tips * 2; i++) {
      const a = (i + k * 0.7 + (roll(i) - 0.5) * 0.7) / (tips * 2) * TAU, tip = i % 2 === 0, r = out * (tip ? 0.86 + 0.28 * roll(i + 40) : 0.56), c = Math.cos(a), s = Math.sin(a)
      ring.push(m.vertex([c * r, edge + (tip ? -0.05 : 0.09) * out * 2, s * r], [c * 0.8, 0.6, s * 0.8], tip ? blend(dark, light, 0.7 + 0.3 * roll(i + 80)) : dark))
    }
    for (let i = 0; i < ring.length; i++) m.face(middle, ring[(i + 1) % ring.length], ring[i])
  }
}

type Rows = readonly [number, number][]

/** A tree whose trunk stands clear under its boughs, which is what it is known by: metres at scale 1, colours low and high. */
interface Bole { top: number; foot: number; reach: (share: number) => number; trunk: Rows; bark: [number, number]; leaf: [number, number] }
/** A giant's flared foot in moss, its cinnamon trunk bare to 25 m, and a column of short boughs with a blunt top (redwoods/redwoodTree.ts). */
const REDWOOD: Bole = { top: 61.3, foot: 25, reach: t => 8.3 * (1 - 0.5 * t ** 3.8), trunk: [[-1, 3.1], [1.2, 2.5], [4, 2.05], [30, 1.35], [56, 0.3]], bark: [0x5e4a35, 0xa0664a], leaf: [0x1f4434, 0x5c8c4e] }
/** As tall for its girth as it will ever be, and it ends in a spire. */
const REDWOOD_YOUNG: Bole = { top: 61.3, foot: 11.5, reach: t => 5.9 - 3.95 * t ** 1.7, trunk: [[-1, 1.6], [1.5, 1.12], [6, 1], [24, 0.7], [56, 0.1]], bark: [0x5e4a35, 0xa0664a], leaf: [0x1f4434, 0x5c8c4e] }
/** The Sierra pine (conifers/coniferTree.ts `sierraPine`): grey bark and ragged tiers. */
const PINE: Bole = { top: 19.4, foot: 7.6, reach: t => 4.3 * (1 - t) ** 0.6, trunk: [[-0.5, 0.7], [1, 0.52], [4.2, 0.37], [9, 0.28], [17, 0.06]], bark: [0x5c4b3e, 0x8a7462], leaf: [0x26401c, 0x63853d] }

function bole(m: FarStandingBuilder, level: Level, { top, foot, reach, trunk, bark, leaf }: Bole, h: number, wear: Wear): void {
  const up = rising(wear, bark[0], bark[1], FAR_SURFACE.matt), dark = wear(leaf[0], FAR_SURFACE.leaf), light = wear(leaf[1], FAR_SURFACE.leaf)
  // Out of its foot's colour halfway along the rows. Fewer rows farther off: without the flare, then only the foot and one up in the boughs.
  m.lathe(share => up(Math.min(1, share * 2)), 0, 0, level === 0 ? trunk : level === 1 ? trunk.filter((_, j) => j !== 1) : [trunk[0], trunk[3]], level === 0 ? 8 : level === 1 ? 4 : 3)
  if (level < 2) { skirts(m, level, foot, top, reach, dark, light, h); return }
  m.lathe(share => blend(dark, light, 0.3 + share * 0.4), 0, 0, [[foot, reach(0) * 0.7], [foot + (top - foot) * 0.65, reach(0.65) * 0.85], [top, 0]], 4)
}

/** A round-headed tree, metres at scale 1. Near, a crown of several lobes, each `[height, out from the stem, radius]`; then one crown of `middle`, and of `far`. */
interface Round { trunk: Rows; bark: [number, number]; leaf: [number, number]; lobes: readonly (readonly [number, number, number])[]; middle: Rows; far: Rows; clear?: true }
const BROADLEAF: Round = {
  trunk: [[-0.5, 0.7], [0.6, 0.42], [3.6, 0.3]], bark: [0x5a4030, 0x5a4030], leaf: [0x37602a, 0x77a344],
  lobes: [[5.7, 0, 2.5], [4.4, 1.75, 1.5], [4.4, 1.75, 1.5], [4.4, 1.75, 1.5], [4.4, 1.75, 1.5]],
  middle: [[2.5, 1.2], [3.6, 2.9], [5.4, 3.2], [7.2, 1.9], [8.2, 0]], far: [[2.2, 1.8], [5, 3.1], [8.1, 0]],
}
/** Slim and pale, under a narrow crown of yellow-green (conifers/riparianTree.ts). `clear`: its trunk is still seen from far off. */
const ASPEN: Round = {
  trunk: [[-0.5, 0.56], [1, 0.46], [12, 0.18]], bark: [0xa9ad97, 0xd6dac8], leaf: [0x668f32, 0xaec95a], clear: true,
  lobes: [[13.6, 0, 1.8], [5.6, 0.9, 2.2], [7.4, 1, 2.3], [9.3, 0.9, 2.1], [11, 0.7, 1.9]],
  middle: [[4.4, 0.9], [6.6, 2.6], [11, 2.7], [14, 1.6], [15.7, 0]], far: [[4.4, 1.3], [9.5, 3], [15.7, 0]],
}
/** A stout fork under a broad emerald crown. */
const COTTONWOOD: Round = {
  trunk: [[-0.5, 0.66], [1.2, 0.56], [7, 0.4]], bark: [0x55514a, 0x7a766b], leaf: [0x457c28, 0x8fbd4a], clear: true,
  lobes: [[13, 0, 3.5], [8, 2.5, 3], [10, 2.3, 3.1], [8.4, 2.5, 3], [10.6, 2.2, 3]],
  middle: [[5.2, 1.7], [8, 4.2], [12, 4.7], [15.3, 3], [17.2, 0]], far: [[5, 2.2], [11.3, 4.8], [17.2, 0]],
}

function round(m: FarStandingBuilder, level: Level, { trunk, bark, leaf, lobes, middle, far, clear }: Round, h: number, wear: Wear): void {
  const leaves = rising(wear, leaf[0], leaf[1])
  if (level < 2 || clear) m.lathe(rising(wear, bark[0], bark[1], FAR_SURFACE.matt), 0, 0, level < 2 ? trunk : [trunk[0], trunk[2]], level === 0 ? 6 : level === 1 ? 4 : 3)
  if (level > 0) { m.lathe(leaves, 0, 0, level === 1 ? middle : far, level === 1 ? 6 : 4); return }
  for (const [i, [y, out, r]] of lobes.entries()) {
    const a = (i - 1 + (h >>> 24) / 255) / 4 * TAU, up = out > 0 ? (hash2(i - 1, 3, h) & 255) / 255 : 0, wide = r + up * 0.35
    m.lathe(leaves, Math.cos(a) * out, Math.sin(a) * out, [0.12, 0.35, 0.6, 0.82, 1].map((t): [number, number] => [y + up * 1.6 - Math.cos(t * Math.PI) * wide * 0.86, Math.sin(t * Math.PI) * wide]), 7)
  }
}

/** A willow about 10 m tall at scale 1: straight to 4 m, then out over its own +x under a dome, hung with strands. */
function willow(m: FarStandingBuilder, level: Level, h: number, wear: Wear): void {
  const leaf = rising(wear, 0x4c6b2f, 0x8fad55), out = 2
  if (level === 2) { m.lathe(leaf, out, 0, [[3, 3.3], [7.6, 3.9], [10.2, 0]], 4); return }
  m.lathe(wear(0x635f55), 0, 0, [[-0.5, 0.62], [1.5, 0.52], [3.9, 0.42]], level === 0 ? 6 : 4)
  m.addBeam(wear(0x635f55), [0.05, 3.7, 0], [out, 7, 0], 0.3)
  m.lathe(leaf, out, 0, [[6.1, 3.2], [7.8, 3.9], [9.5, 2.4], [10.2, 0]], level === 0 ? 9 : 6)
  const strands = level === 0 ? 22 : 10, root = leaf(0.55), tip = leaf(0.2)
  for (let i = 0; i < strands; i++) {
    // Every third hangs from under the dome, so that it is not seen to be hollow.
    const a = i / strands * TAU, half = Math.PI / strands * 1.1, r = i % 3 === 2 ? 2.4 : 3.6, low = 1.9 + 2.6 * (hash2(i, 5, h) & 255) / 255
    const at = (angle: number, y: number, tint: FarTint): number => m.vertex([out + Math.cos(angle) * r, y, Math.sin(angle) * r], [Math.cos(a) * 0.95, 0.3, Math.sin(a) * 0.95], tint)
    m.face(at(a - half, 7.2, root), at(a + half, 7.2, root), at(a, low, tip))
  }
}

/** The one stump the game grows (`redwoodStumpSize`), scale 1: height, radius and colour, up its bark, over its lip and down its hollow. */
const STUMP: readonly (readonly [number, number, number])[] = [[-0.5, 2.55, 0x5e4a35], [0.7, 2.4, 0x8a5b43], [2.4, 2.25, 0xa87a58], [2.25, 1.6, 0x3a2c24], [0.3, 0, 0x1c1714]]

/** A fallen redwood along its own x, its torn root plate at the negative end (`REDWOOD_LOG`): earth on the plate, bark, moss where the rain falls, and pale wood at the break. */
function log(m: FarStandingBuilder, level: Level, wear: Wear): void {
  const sides = level === 0 ? 9 : level === 1 ? 6 : 4, first: number[] = [], bark = wear(0x8a5b43), moss = wear(0x5d6f3c)
  const rows: [number, number, FarTint][] = [[-8, 0, wear(0x5f4a38)], [-7.5, 2.1, wear(0x6e543f)], [-6.1, 1.45, bark], [REDWOOD_LOG.half - 0.2, 1.02, bark], [REDWOOD_LOG.half, 0, wear(0xb08a66)]]
  for (const [j, [x, r, tint]] of rows.entries()) {
    const [x0, r0] = rows[Math.max(0, j - 1)], [x1, r1] = rows[Math.min(rows.length - 1, j + 1)], k = 1 / Math.hypot(x1 - x0, r0 - r1)
    for (let i = 0; i <= sides; i++) {
      const c = Math.cos(i / sides * TAU), s = Math.sin(i / sides * TAU), up = -c * (x1 - x0) * k
      const at = m.vertex([x, REDWOOD_LOG.axisY - c * r, s * r], [(r0 - r1) * k, up, s * (x1 - x0) * k], tint === bark ? blend(bark, moss, Math.max(0, up) * 0.6) : tint)
      if (i === 0) first.push(at)
    }
  }
  for (let j = 0; j + 1 < rows.length; j++) for (let i = 0; i < sides; i++) {
    const a = first[j] + i, b = first[j + 1] + i
    if (rows[j][1] > 0) m.face(a, b, a + 1)
    if (rows[j + 1][1] > 0) m.face(a + 1, b, b + 1)
  }
}

/** A palm about 9 m tall at scale 1: a leaning stem and drooping fronds, each folded along its rib. */
function palm(m: FarStandingBuilder, level: Level, wear: Wear): void {
  m.lathe(rising(wear, 0x7a5a3a, 0x9a7a52, FAR_SURFACE.matt), 0, 0, [[-0.4, 0.5], [4.1, 0.27], [8.6, 0.2]], level === 0 ? 6 : 3, 2.1)
  const fronds = level === 0 ? 11 : level === 1 ? 8 : 5, leaf = wear(0x3f7a2a), end = wear(0x8fae3e), heart: [number, number, number] = [2.1, 8.6, 0]
  for (let i = 0; i < fronds; i++) {
    const a = i / fronds * TAU + 0.3, c = Math.cos(a), s = Math.sin(a), lift = (i % 3) * 0.35, wide = level === 2 ? 0.95 : 0.7
    const at = (out: number, up: number, side: number): [number, number, number] => [heart[0] + c * out - s * side, heart[1] + up, s * out + c * side]
    const up: [number, number, number] = [c * 0.3, 0.95, s * 0.3], from = m.vertex(heart, up, leaf), tip = m.vertex(at(4.4, lift - 1.5, 0), up, end)
    const left = m.vertex(at(2.3, lift + 0.25, wide), up, leaf), right = m.vertex(at(2.3, lift + 0.25, -wide), up, leaf)
    if (level === 2) { m.face(from, left, right); m.face(left, tip, right); continue }
    const rib = m.vertex(at(2.3, lift + 0.6, 0), up, leaf)
    m.face(from, left, rib); m.face(from, rib, right); m.face(left, tip, rib); m.face(rib, tip, right)
  }
}
