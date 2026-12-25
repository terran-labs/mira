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
import { SPECIES, TREE_STRIDE, plantSpread } from '../terrain/forest'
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
/** Metres tall at scale 1, for the ones well under a tree's 20 m. */
const TALL: Record<number, number> = { [SPECIES.bush]: 1.5, [SPECIES.crystal]: 2.8, [SPECIES.snag]: 6.5, [SPECIES.cactus]: 5.8 }
/** Metres a plant's foot is sunk at scale 1 (trees.ts `FOOT_SINK`). */
const SINK: Record<number, number> = { [SPECIES.bush]: 0.1, [SPECIES.crystal]: 0.1, [SPECIES.snag]: 0.2, [SPECIES.cactus]: 0.3, [SPECIES.palm]: 0.3 }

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
export function addFarPlants(m: FarStandingBuilder, data: Pick<TerrainData, 'trees' | 'treeOriginalSlots' | 'seed' | 'settings' | 'size'>, site: ArchSite, radius: number, ground: (x: number, z: number) => number): Float32Array {
  const { trees, size } = data, [px, , pz] = site.pose.p, [nx, , nz] = site.pose.n
  const desert = Math.round(data.settings.look) === LOOK_DESERT, sierra = sierraForestActive(data), shows = overSkyline(site, radius, ground)
  const picked: { i: number; x: number; z: number; rank: number }[] = []
  for (let i = 0; (i + 1) * TREE_STRIDE <= trees.length; i++) {
    const at = i * TREE_STRIDE, species = trees[at + 4]
    if (desert && (species === SPECIES.cactus || species === SPECIES.palm)) continue
    const x = wrapDelta(px, trees[at], size), z = wrapDelta(pz, trees[at + 2], size), far = Math.hypot(x, z)
    if (far > REACH || inArchClearing(site, x, z, plantSpread(species)) || !shows(x, z, trees[at + 1] + (TALL[species] ?? 20) * trees[at + 3])) continue
    // The view is out of one face or the other: what stands off to the side is seen last.
    picked.push({ i, x, z, rank: far * 2 - Math.abs(x * nx + z * nz) })
  }
  picked.sort((a, b) => a.rank - b.rank || a.i - b.i)
  const drawn: number[] = []
  for (let k = 0; k < Math.min(picked.length, MOST); k++) {
    const { i, x, z } = picked[k], at = i * TREE_STRIDE, scale = trees[at + 3], species = trees[at + 4]
    // The game's own turn, girth and shade for this plant (trees.ts).
    const h = hash2(data.treeOriginalSlots?.[i] ?? i, 7, data.seed), byte = (n: number): number => ((h >>> n) & 255) / 255
    const y = Math.min(trees[at + 1], ground(trees[at], trees[at + 2])) - (SINK[species] ?? 0.4) * scale
    m.place(x, y, z, byte(0) * TAU, scale * (0.85 + 0.3 * byte(8)), scale)
    const shade = (0.82 + 0.34 * byte(16)) ** (1 / 2.2)
    const wear: Wear = (hex, surface = FAR_SURFACE.matt) => [(hex >> 16 & 255) * shade, (hex >> 8 & 255) * shade, (hex & 255) * shade, surface].map(v => Math.min(255, Math.round(v))) as unknown as FarTint
    const before = m.triangles
    plant(m, species, k < NEAR ? 0 : k < NEAR + MIDDLE ? 1 : 2, sierra, h, wear)
    if (m.triangles > before) drawn.push(trees[at], trees[at + 2])
  }
  return new Float32Array(drawn)
}

function plant(m: FarStandingBuilder, species: number, level: Level, sierra: boolean, h: number, wear: Wear): void {
  switch (species) {
    case SPECIES.alpineFir: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.fir : 15.8, 4.45, 0.52, sierra, h, wear); break
    case SPECIES.alpineHemlock: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.hemlock : 13.8, 4.8, 0.58, sierra, h, wear); break
    case SPECIES.alpineKrum: conifer(m, level, sierra ? SIERRA_CROWN_HEIGHT.krum : 7.6, 4.2, 0.35, sierra, h, wear); break
    case SPECIES.conifer: conifer(m, level, 11.2, 2.9, 0.42, sierra, h, wear); break
    case SPECIES.broadleaf: broadleaf(m, level, h, wear); break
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
  const skirts = level === 0 ? 8 : 4, tips = level === 0 ? 7 : 5
  for (let k = 0; k < skirts; k++) {
    const t = k / skirts, roll = (i: number): number => (hash2(i, k, h) & 255) / 255
    const out = radius * (1 - t) ** 0.8, edge = foot + (height - foot) * t, top = Math.min(height, edge + (height - foot) / skirts * 1.75)
    const middle = m.vertex([0, top, 0], [0, 1, 0], blend(dark, light, 0.25)), ring: number[] = []
    for (let i = 0; i < tips * 2; i++) {
      const a = (i + k * 0.7 + (roll(i) - 0.5) * 0.7) / (tips * 2) * TAU, tip = i % 2 === 0, r = out * (tip ? 0.86 + 0.28 * roll(i + 40) : 0.56), c = Math.cos(a), s = Math.sin(a)
      ring.push(m.vertex([c * r, edge + (tip ? -0.05 : 0.09) * out * 2, s * r], [c * 0.8, 0.6, s * 0.8], tip ? blend(dark, light, 0.7 + 0.3 * roll(i + 80)) : dark))
    }
    for (let i = 0; i < ring.length; i++) m.face(middle, ring[(i + 1) % ring.length], ring[i])
  }
}

/** A round tree about 8 m tall at scale 1: near, a crown of several lobes. */
function broadleaf(m: FarStandingBuilder, level: Level, h: number, wear: Wear): void {
  const leaf = rising(wear, 0x37602a, 0x77a344)
  if (level === 2) { m.lathe(leaf, 0, 0, [[2.2, 1.8], [5, 3.1], [8.1, 0]], 4); return }
  m.lathe(wear(0x5a4030), 0, 0, [[-0.5, 0.7], [0.6, 0.42], [3.6, 0.3]], level === 0 ? 6 : 4)
  if (level === 1) { m.lathe(leaf, 0, 0, [[2.5, 1.2], [3.6, 2.9], [5.4, 3.2], [7.2, 1.9], [8.2, 0]], 6); return }
  const lobe = (x: number, y: number, z: number, r: number): void => m.lathe(leaf, x, z, [0.12, 0.35, 0.6, 0.82, 1].map((t): [number, number] => [y - Math.cos(t * Math.PI) * r * 0.86, Math.sin(t * Math.PI) * r]), 7)
  lobe(0, 5.7, 0, 2.5)
  for (let i = 0; i < 4; i++) {
    const a = (i + (h >>> 24) / 255) / 4 * TAU, up = (hash2(i, 3, h) & 255) / 255
    lobe(Math.cos(a) * 1.75, 4.4 + up * 1.6, Math.sin(a) * 1.75, 1.5 + up * 0.35)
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
