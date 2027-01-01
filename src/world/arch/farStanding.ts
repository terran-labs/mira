/**
 * World arch (#993): what stands on the far world, as one mesh. Its space bases, in their real
 * places, at their real heights and turned as they stand; `farPlants.ts` adds its trees.
 *
 * The planet is small and round: from a driver's eye 25 m before the opening, level far ground is
 * a sliver a few pixels high. What stands on that ground is what fills the opening, and a lit
 * tower is how one world is told from another. So the pieces of a base's own plan are drawn here
 * (`architecture/grammar.ts`), in their plan's colours, with the biome's own roof over its domes
 * (`gardenDesign`), as plain shapes: a base is met here from a few hundred metres.
 *
 * It does not use the game's own builder (`architecture/meshBuilder.ts`), which carries the
 * physics engine and three.js, and this runs in the far world's worker. The shapes follow that
 * file's horizon level, and `tests/world/arch-far-view.test.ts` holds the two to one outline.
 *
 * Pure: typed arrays only.
 */
import { wrapDelta } from '../../../shared/wrap'
import { generateWorldSpaceBase } from '../architecture/archetypes'
import type {
  ArchMaterialRole, ArchPalette, DeckSpec, DomeSpec, MinaretSpireSpec, OgeeArchSpec, OnionDomeSpec, RoomSpec, SpaceBasePlan, SpireSpec, SweepingArchSpec,
} from '../architecture/grammar'
import { deckSideCount, resolveRoads, roomRoofFlank, type ResolvedRoad } from '../architecture/roadLanding'
import { emitSail } from '../architecture/sail'
import { emitShard } from '../architecture/shardMesh'
import { gardenDesign } from '../architecture/spaceBaseGardens'
import type { SpaceBasePlacement } from '../architecture/spaceBaseLayout'

export interface FarStanding {
  /** Metres from the far arch's ground point (x, z) and true height (y), as the ground's. */
  positions: Float32Array
  normals: Float32Array
  /** sRGB bytes; alpha says what the surface is (`FAR_SURFACE`), the same over a whole triangle. */
  colors: Uint8Array
  indices: Uint32Array
  /** How many of the triangles are bases; the rest are plants. For the report. */
  baseTriangles: number
}

/** What a standing thing's surface is, as the colour's alpha byte. */
export const FAR_SURFACE = { matt: 0, leaf: 85, glass: 170, glow: 255 } as const
/** A colour, sRGB bytes, and its `FAR_SURFACE`. */
export type FarTint = readonly [number, number, number, number]

type V3 = [number, number, number]
type Ground = (x: number, z: number) => number
const TAU = Math.PI * 2

/** How much of a role's colour is worn to its own grey, as the game's finish wears it (`biosphereFx.ts`). */
const WEAR: Partial<Record<ArchMaterialRole, number>> = { deck: 0.48, shell: 0.17, trim: 0.17 }

/** The onion dome's outline (`meshBuilder.ts` `onionDomeProfile`): height and radius, each 0 to 1 of the dome's own, for a belly of `swell`. */
const onion = (swell: number): [number, number][] => [[0, 0.93], [0.14, 0.5175 + 0.5 * swell], [0.28, swell], [0.46, 0.3725 + 0.5 * swell], [0.64, 0.56], [0.82, 0.205], [1, 0]]

/** Collects triangles in one thing's own frame and lays them down in the far arch's. */
export class FarStandingBuilder {
  private readonly pos: number[] = []
  private readonly nor: number[] = []
  private readonly col: number[] = []
  private readonly idx: number[] = []
  private px = 0
  private py = 0
  private pz = 0
  private c = 1
  private s = 0
  private wide = 1
  private tall = 1
  private readonly tints = new Map<ArchMaterialRole, FarTint>()

  get triangles(): number { return this.idx.length / 3 }

  /** Where the next things stand: metres from the far arch's ground point, true height, the turn about it, and their size across and up. */
  place(x: number, y: number, z: number, yaw: number, wide = 1, tall = 1): void {
    this.px = x; this.py = y; this.pz = z; this.c = Math.cos(yaw); this.s = Math.sin(yaw); this.wide = wide; this.tall = tall
  }

  private tint(of: ArchMaterialRole | FarTint): FarTint { return typeof of === 'string' ? this.tints.get(of)! : of }

  /** The colours of the base about to be added. */
  paint(palette: ArchPalette): void {
    for (const role of ['shell', 'deck', 'glass', 'glow', 'trim', 'accent', 'foliage', 'soil', 'blossom'] as const) {
      const hex = parseInt(palette[role].slice(1), 16), wear = WEAR[role] ?? 0
      const linear = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map(v => (v / 255) ** 2.2)
      const grey = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
      const worn = linear.map((v, i) => Math.round(Math.min(1, v + (grey * [1.05, 1.02, 0.97][i] - v) * wear) ** (1 / 2.2) * 255))
      this.tints.set(role, [worn[0], worn[1], worn[2], role === 'glass' ? FAR_SURFACE.glass : role === 'glow' || role === 'blossom' ? FAR_SURFACE.glow : FAR_SURFACE.matt])
    }
  }

  /** One corner in the thing's own frame. Returns its number, for `face`. */
  vertex(p: V3, n: V3, tint: FarTint): number {
    const at = this.pos.length / 3, { c, s } = this, x = p[0] * this.wide, z = p[2] * this.wide
    this.pos.push(this.px + x * c + z * s, this.py + p[1] * this.tall, this.pz - x * s + z * c)
    this.nor.push(n[0] * c + n[2] * s, n[1], -n[0] * s + n[2] * c)
    this.col.push(tint[0], tint[1], tint[2], tint[3])
    return at
  }

  face(a: number, b: number, c: number): void { this.idx.push(a, b, c) }

  // The drawing methods base detail and shard/sail emitters are written against (`BaseDetail`).
  readonly buildCollider = false
  addRoad(): void {}

  addTri(role: ArchMaterialRole | FarTint, a: V3, b: V3, c: V3, _collide = false, normals?: readonly [V3, V3, V3]): void {
    if (a === b || b === c || a === c) return
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, length = Math.hypot(x, y, z)
    if (!(length > 1e-9)) return
    const flat: V3 = [x / length, y / length, z / length], tint = this.tint(role)
    this.idx.push(this.vertex(a, normals?.[0] ?? flat, tint), this.vertex(b, normals?.[1] ?? flat, tint), this.vertex(c, normals?.[2] ?? flat, tint))
  }

  addQuad(role: ArchMaterialRole | FarTint, a: V3, b: V3, c: V3, d: V3, _collide = false): void {
    this.addTri(role, a, b, c)
    this.addTri(role, a, c, d)
  }

  /** A square bar from a to b. */
  addBeam(role: ArchMaterialRole | FarTint, a: V3, b: V3, radius: number, _collide = false): void {
    const d: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], length = Math.hypot(...d)
    if (length < 1e-4) return
    const t = d.map(v => v / length) as V3, side: V3 = Math.abs(t[1]) > 0.92 ? [0, t[2], -t[1]] : [-t[2], 0, t[0]]
    const k = radius / (Math.hypot(...side) || 1), u = side.map(v => v * k) as V3
    const w: V3 = [t[1] * u[2] - t[2] * u[1], t[2] * u[0] - t[0] * u[2], t[0] * u[1] - t[1] * u[0]]
    const ring = (p: V3): V3[] => [u, w, u.map(v => -v) as V3, w.map(v => -v) as V3].map(o => [p[0] + o[0], p[1] + o[1], p[2] + o[2]])
    const from = ring(a), to = ring(b)
    for (let i = 0; i < 4; i++) this.addQuad(role, from[i], from[(i + 1) % 4], to[(i + 1) % 4], to[i])
  }

  addTorusRing(role: ArchMaterialRole, x: number, y: number, z: number, major: number, minor: number, around: number, _round = 6): void {
    // Three sides: a ring is a line of light or a rim from here.
    this.lathe(role, x, z, Array.from({ length: 4 }, (_, j): [number, number] => [y + Math.sin(j * TAU / 3) * minor, major + Math.cos(j * TAU / 3) * minor]), around)
  }

  addCylinder(role: ArchMaterialRole, x: number, y: number, z: number, bottom: number, top: number, height: number, sides: number, _collide = false, leanX = 0, leanZ = 0): void {
    this.lathe(role, x, z, [[y, bottom], [y + height, top]], sides, leanX, leanZ)
    if (top > 1e-3) this.disc(role, x + leanX, y + height, z + leanZ, top, sides)
  }

  /** A turned shape: rows of height and radius, smooth round and from row to row. `lean` moves its top row. A colour may change from its first row (0) to its last (1). */
  lathe(role: ArchMaterialRole | FarTint | ((share: number) => FarTint), x: number, z: number, rows: readonly [number, number][], sides: number, leanX = 0, leanZ = 0): void {
    const last = rows.length - 1, first: number[] = []
    for (let j = 0; j <= last; j++) {
      const [y, r] = rows[j], [y0, r0] = rows[Math.max(0, j - 1)], [y1, r1] = rows[Math.min(last, j + 1)]
      const rise = y1 - y0, run = r0 - r1, k = 1 / (Math.hypot(rise, run) || 1), share = last > 0 ? j / last : 0, tint = typeof role === 'function' ? role(share) : this.tint(role)
      for (let i = 0; i <= sides; i++) {
        const a = i / sides * TAU, c = Math.cos(a), s = Math.sin(a)
        const at = this.vertex([x + leanX * share + c * r, y, z + leanZ * share + s * r], [c * rise * k, run * k, s * rise * k], tint)
        if (i === 0) first.push(at)
      }
    }
    for (let j = 0; j < last; j++) for (let i = 0; i < sides; i++) {
      const a = first[j] + i, b = first[j + 1] + i
      if (rows[j][1] > 1e-3) this.idx.push(a, b, a + 1)
      if (rows[j + 1][1] > 1e-3) this.idx.push(a + 1, b, b + 1)
    }
  }

  disc(role: ArchMaterialRole, x: number, y: number, z: number, radius: number, sides: number, yaw = 0, inner = 0): void {
    const tint = this.tint(role), up: V3 = [0, 1, 0], at = (r: number, i: number): number => this.vertex([x + Math.cos(yaw + i / sides * TAU) * r, y, z + Math.sin(yaw + i / sides * TAU) * r], up, tint)
    const outer = Array.from({ length: sides + 1 }, (_, i) => at(radius, i))
    if (inner > 0.2) {
      const hole = Array.from({ length: sides + 1 }, (_, i) => at(inner, i))
      for (let i = 0; i < sides; i++) this.idx.push(hole[i], hole[i + 1], outer[i + 1], hole[i], outer[i + 1], outer[i])
    } else {
      const middle = this.vertex([x, y, z], up, tint)
      for (let i = 0; i < sides; i++) this.idx.push(middle, outer[i + 1], outer[i])
    }
  }

  /** A box from its middle and half sizes, turned about its own middle. */
  box(role: ArchMaterialRole, at: V3, hx: number, hy: number, hz: number, yaw = 0): void {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const p = (i: number): V3 => { const x = i & 1 ? hx : -hx, y = i & 2 ? hy : -hy, z = i & 4 ? hz : -hz; return [at[0] + x * c + z * s, at[1] + y, at[2] - x * s + z * c] }
    const [a, b, d, e, f, g, h, k] = [0, 1, 2, 3, 4, 5, 6, 7].map(p)
    this.addQuad(role, d, h, k, e); this.addQuad(role, f, g, k, h); this.addQuad(role, b, a, d, e); this.addQuad(role, g, b, e, k); this.addQuad(role, a, f, h, d)
  }

  /** `baseTriangles` as counted once the bases were in. */
  finish(baseTriangles = 0): FarStanding {
    // Never empty: the mesh exists before a world with nothing standing on it arrives.
    if (this.idx.length === 0) return emptyFarStanding()
    return { positions: new Float32Array(this.pos), normals: new Float32Array(this.nor), colors: new Uint8Array(this.col), indices: new Uint32Array(this.idx), baseTriangles }
  }
}

/** One triangle of no size: what the mesh holds before a world arrives, and on a world with nothing standing. */
export function emptyFarStanding(): FarStanding {
  return { positions: new Float32Array(9), normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), colors: new Uint8Array(12), indices: new Uint32Array([0, 1, 2]), baseTriangles: 0 }
}

/**
 * A world's space bases about its arch at world (cx, cz). `ground` is the height of that world's
 * ground. The world wraps: each base stands at whichever of its images is nearer the arch.
 */
export function addFarBases(m: FarStandingBuilder, bases: readonly SpaceBasePlacement[], ground: Ground, cx: number, cz: number, size: number): void {
  for (const p of bases) {
    const source = p.plan ?? generateWorldSpaceBase(p.archetype, p.look, p.seed)
    const design = p.featured ? gardenDesign(p.featured.biome, source) : { plan: source, detail: undefined }
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw)
    m.place(wrapDelta(cx, p.x, size), p.y, wrapDelta(cz, p.z, size), p.yaw)
    addFarBase(m, design.plan, (x, z) => ground(p.x + x * c + z * s, p.z - x * s + z * c) - p.y)
    design.detail?.(m, design.plan, 2)
  }
}

/** One base in its own frame: its plan's pieces as the game's horizon level draws them. `ground` is measured from the base's own floor. */
export function addFarBase(m: FarStandingBuilder, plan: SpaceBasePlan, ground: Ground = () => 0): void {
  m.paint(plan.palette)
  const roads = resolveRoads(plan.primitives, 3, ground)
  /** How deep a foot goes so that it never hangs over a slope. */
  const foot = (x: number, z: number, floor: number): number => Math.min(floor, ground(x, z) - 4)
  for (const [index, p] of plan.primitives.entries()) switch (p.kind) {
    case 'plinth': {
      let deep = p.y - p.depth
      for (let i = 0; i < 8; i++) deep = Math.min(deep, ground(p.x + Math.cos(i / 8 * TAU) * p.bottomRadius, p.z + Math.sin(i / 8 * TAU) * p.bottomRadius) - 4)
      m.lathe('trim', p.x, p.z, [[deep, p.bottomRadius], [p.y - 0.12, p.topRadius]], Math.max(8, Math.round(p.sides * 0.45)))
      break
    }
    case 'deck': addDeck(m, p, foot); break
    case 'ramp': addRoad(m, roads.get(index)!, p.thickness, false, p.supportEvery ?? 4, Boolean(p.guardRails), ground, foot); break
    case 'overpass': addRoad(m, roads.get(index)!, p.thickness, Boolean(p.closed), p.pylons && p.pylons > 0 ? Math.max(2, Math.floor(p.points.length / p.pylons)) : 4, Boolean(p.guardRails), ground, foot); break
    case 'skybridge': {
      const road = roads.get(index)!
      addRoad(m, road, p.thickness, false, p.pylons && p.pylons > 0 ? Math.max(2, Math.floor((road.points.length - 1) / (p.pylons + 1))) : 0, p.guardRails ?? true, ground, foot)
      break
    }
    case 'room': addRoom(m, p); break
    case 'dome': addDome(m, p); break
    case 'spire': addSpire(m, p, foot); break
    case 'arch': addSweepingArch(m, p, foot); break
    case 'onion-dome': addOnionDome(m, p); break
    case 'ogee-arch': addOgeeArch(m, p, foot); break
    case 'minaret': addMinaret(m, p, foot); break
    case 'shard': emitShard(m, p, 3, ground); break
    case 'sail': emitSail(m, p, 3, foot(p.x, p.z, -6)); break
    case 'oasis-pool': m.disc('glass', p.x, p.y + 0.1, p.z, p.radius, p.sides); break
    // Laid flat on the ground: nothing of them stands.
    case 'avenue': case 'girih-rosette': break
    // A part the game gains and this does not know stops the typecheck here, or a far base would stand without it.
    default: p satisfies never
  }
}

type Foot = (x: number, z: number, floor: number) => number

function addDeck(m: FarStandingBuilder, d: DeckSpec, foot: Foot): void {
  const sides = deckSideCount(d, 3), inner = d.innerRadius ?? 0, yaw = d.yaw ?? 0, low = d.y - d.thickness
  const ring = (radius: number, y: number, i: number): V3 => [d.x + Math.cos(yaw + i / sides * TAU) * radius, y, d.z + Math.sin(yaw + i / sides * TAU) * radius]
  // A guard rail closes the rim to a solid band from here.
  const rim = d.y + (d.guardRails && d.y > 1.5 ? 0.56 : 0)
  for (let i = 0; i < sides; i++) {
    m.addQuad('shell', ring(d.radius * 0.96, low, i), ring(d.radius, rim, i), ring(d.radius, rim, i + 1), ring(d.radius * 0.96, low, i + 1))
    if (inner > 0.2) m.addQuad('shell', ring(inner, rim, i), ring(inner, low, i), ring(inner, low, i + 1), ring(inner, rim, i + 1))
  }
  m.disc('deck', d.x, d.y, d.z, d.radius, sides, yaw, inner)
  if (d.y > 1.5) m.disc('shell', d.x, low, d.z, d.radius * 0.96, sides, yaw, inner)
  if (d.glowRim) {
    m.lathe('glow', d.x, d.z, [[d.y - d.thickness * 0.25 - 0.16, d.radius + 0.1], [d.y - d.thickness * 0.25 + 0.16, d.radius + 0.1]], sides)
    if (inner > 0.2) m.lathe('glow', d.x, d.z, [[d.y - d.thickness * 0.25 - 0.14, inner - 0.1], [d.y - d.thickness * 0.25 + 0.14, inner - 0.1]], sides)
  }
  if (!d.columns || low <= 0.2) return
  const out = inner > 0 ? (d.radius + inner) * 0.5 : d.radius * 0.72
  for (let i = 0; i < d.columns; i++) {
    const a = yaw + (i + 0.5) * TAU / d.columns, x = d.x + Math.cos(a) * out, z = d.z + Math.sin(a) * out, bottom = foot(x, z, -6)
    m.lathe('shell', x, z, [[bottom, 1.4], [low + 0.05, 0.95]], 5)
  }
}

function addRoad(m: FarStandingBuilder, road: ResolvedRoad, thickness: number, closed: boolean, every: number, rails: boolean, ground: Ground, foot: Foot): void {
  const { points } = road, { left, right } = road.edges, n = points.length, count = closed ? n : n - 1
  if (n < 2) return
  const over = points.map(([x, y, z]) => y - ground(x, z))
  // Where the road stands clear of the ground its rail closes to a band; on the ground its skirt goes under it.
  const top = (i: number): number => points[i][1] + (rails && over[i] > 0.45 ? 0.56 : 0)
  const low = (i: number): number => points[i][1] - (over[i] < 3.2 ? Math.max(thickness, over[i] + 0.8) : thickness)
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n
    m.addQuad('deck', left[i], left[j], right[j], right[i])
    for (const edge of [left, right]) {
      const at = (k: number, y: number): V3 => [edge[k][0], y, edge[k][2]]
      m.addQuad('shell', at(i, low(i)), at(i, top(i)), at(j, top(j)), at(j, low(j)))
    }
    if (over[i] > 3 || over[j] > 3) m.addQuad('shell', [left[i][0], low(i), left[i][2]], [right[i][0], low(i), right[i][2]], [right[j][0], low(j), right[j][2]], [left[j][0], low(j), left[j][2]])
  }
  if (every > 0) for (let i = every; i < count; i += every) {
    const [x, y, z] = points[i]
    if (y - thickness - ground(x, z) < 0.75) continue
    m.lathe('shell', x, z, [[foot(x, z, -6), 1.15], [y - thickness + 0.05, 0.85]], 5)
  }
}

function addRoom(m: FarStandingBuilder, r: RoomSpec): void {
  const c = Math.cos(r.yaw), s = Math.sin(r.yaw), half = r.length / 2, wide = r.halfWidth + r.wallThickness, roof = r.ceilingHeight + 1
  const at = (x: number, y: number, z: number): V3 => [r.x + x * c + z * s, r.y + y, r.z - x * s + z * c]
  m.box('deck', [r.x, r.y - 0.35, r.z], wide, 0.35, half, r.yaw)
  // The vault, with the skylight along the middle of its crown.
  const lengths = r.skylight ? [-half, -half * 0.6, half * 0.6, half] : [-half, half]
  for (let k = 0; k + 1 < lengths.length; k++) for (let i = 0; i < 5; i++) {
    const a0 = i / 5 * Math.PI, a1 = (i + 1) / 5 * Math.PI, high = (a: number): number => Math.min(roof - 0.04, Math.sin(a) * (r.ceilingHeight + 1.2))
    m.addQuad(r.skylight && k === 1 && i === 2 ? 'glass' : 'shell', at(Math.cos(a0) * wide, high(a0), lengths[k]), at(Math.cos(a1) * wide, high(a1), lengths[k]), at(Math.cos(a1) * wide, high(a1), lengths[k + 1]), at(Math.cos(a0) * wide, high(a0), lengths[k + 1]))
  }
  for (const side of [-1, 1]) {
    const flank = roomRoofFlank(r, side)
    m.box('deck', at(flank.center, flank.height - 0.35, 0), flank.halfWidth, 0.35, flank.halfLength, r.yaw)
  }
  const wing = (r.halfWidth - r.portalHalfWidth) / 2, lintel = Math.max(0.8, (r.ceilingHeight - r.portalHeight) * 0.5)
  for (const end of [-half, half]) {
    if (wing > 0.2) for (const side of [-1, 1]) m.box('trim', at(side * (r.portalHalfWidth + wing), r.portalHeight / 2, end), wing, r.portalHeight / 2, 0.7, r.yaw)
    m.box('accent', at(0, r.portalHeight + lintel, end), r.portalHalfWidth + 1.4, lintel, 0.65, r.yaw)
  }
}

/** A geodesic dome as facets, each its own piece of sky, standing open where it is driven through. */
function addDome(m: FarStandingBuilder, d: DomeSpec): void {
  const rows = 4, round = 12, wide = d.portalHalfWidth ?? 0, high = d.portalHeight ?? 0
  const at = (j: number, i: number): V3 => { const e = j / rows * Math.PI / 2, a = (i + (j % 2) / 2) / round * TAU; return [d.x + Math.cos(e) * Math.cos(a) * d.radius, d.y + Math.sin(e) * d.radius, d.z + Math.cos(e) * Math.sin(a) * d.radius] }
  const facet = (a: V3, b: V3, c: V3): void => {
    const x = Math.abs((a[0] + b[0] + c[0]) / 3 - d.x), y = (a[1] + b[1] + c[1]) / 3 - d.y, z = Math.abs((a[2] + b[2] + c[2]) / 3 - d.z), out = d.radius * 0.45
    if (!d.biosphere && wide > 0 && high > 0 && y <= high && ((x < wide && z > out) || ((d.portalAxes ?? 4) === 4 && z < wide && x > out))) return
    m.addTri('glass', a, b, c)
  }
  const crown: V3 = [d.x, d.y + d.radius, d.z]
  for (let j = 0; j < rows; j++) for (let i = 0; i < round; i++) {
    const odd = j % 2, a = at(j, i), b = at(j, i + 1)
    if (j === rows - 1) { facet(a, crown, b); continue }
    facet(a, at(j + 1, i + odd), b)
    facet(b, at(j + 1, i + odd), at(j + 1, i + odd + 1))
  }
  const foot = Math.max(0.24, d.radius * 0.028)
  m.addTorusRing('shell', d.x, d.y + foot * 0.35, d.z, d.radius, foot, 14)
  if (d.haloRing) {
    m.addTorusRing('glow', d.x, d.y + foot * 0.95, d.z, d.radius + foot * 0.55, 0.14, 14)
    m.addTorusRing('glow', d.x, d.y + d.radius * 0.94, d.z, d.radius * 0.34, 0.18, 12)
  }
}

function addSpire(m: FarStandingBuilder, s: SpireSpec, foot: Foot): void {
  const { x, y, z, baseRadius: r, height: h, leanX = 0, leanZ = 0 } = s, bottom = y <= 1.5 ? foot(x, z, y - 5) : y - 1.2
  m.addCylinder('shell', x, bottom, z, r * 1.08, r * 0.16, y + h * 0.88 - bottom, 8, false, leanX, leanZ)
  m.addCylinder('glow', x + leanX * 0.88, y + h * 0.84, z + leanZ * 0.88, r * 0.32, 0.05, h * 0.18, 6, false, leanX * 0.12, leanZ * 0.12)
  for (let i = 0; i < s.fins; i++) {
    const c = Math.cos(i / s.fins * TAU), n = Math.sin(i / s.fins * TAU), at = (out: number, up: number, lean: number): V3 => [x + leanX * lean + c * out, y + up, z + leanZ * lean + n * out]
    m.addQuad('accent', at(r * 0.6, 0, 0), at(r * 1.48, 0, 0), at(r * 1.2136, h * 0.324, 0.45), at(r * 0.35, h * 0.72, 0.75))
  }
  for (let i = 0; i < s.haloRings; i++) {
    const t = 0.28 + i / Math.max(1, s.haloRings) * 0.56
    m.addTorusRing('glow', x + leanX * t, y + h * t, z + leanZ * t, r * (1.55 - t * 0.65), 0.18, 10)
  }
}

function addSweepingArch(m: FarStandingBuilder, a: SweepingArchSpec, foot: Foot): void {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw), deep = a.thickness * 0.55, pieces = 10
  const at = (angle: number, out: number, side: number): V3 => {
    const crown = Math.sin(angle), x = Math.cos(angle) * (a.halfSpan + out), z = crown * crown * a.sweep + side
    return [a.x + x * c + z * s, a.y + crown * (a.height + out), a.z - x * s + z * c]
  }
  for (let i = 0; i < pieces; i++) {
    const p = Math.PI * (1 - i / pieces), q = Math.PI * (1 - (i + 1) / pieces), t = a.thickness, o = deep * 0.72
    m.addQuad('shell', at(p, 0, deep), at(p, t, o), at(q, t, o), at(q, 0, deep))
    m.addQuad('shell', at(p, t, -o), at(p, 0, -deep), at(q, 0, -deep), at(q, t, -o))
    m.addQuad('shell', at(p, 0, -deep), at(p, 0, deep), at(q, 0, deep), at(q, 0, -deep))
    m.addQuad(a.glowSpine ? 'glow' : 'accent', at(p, t, o), at(p, t, -o), at(q, t, -o), at(q, t, o))
  }
  if (a.terrainFooting || a.y <= 1.5) for (const side of [-1, 1]) {
    const out = side * (a.halfSpan + a.thickness * 0.5), x = a.x + out * c, z = a.z - out * s, tall = a.y - foot(x, z, a.y - 3.5)
    if (tall > 0.1) m.box('shell', [x, a.y - tall / 2, z], a.thickness * 0.5, tall / 2, deep, a.yaw)
  }
}

function addOnionDome(m: FarStandingBuilder, d: OnionDomeSpec): void {
  const { x, y, z, radius: r, yaw = 0 } = d, sides = 10, top = y + d.drumHeight, wide = d.portalHalfWidth ?? 0, high = d.portalHeight ?? 0
  const at = (a: number, out: number, up: number): V3 => { const c = Math.cos(a) * out, s = Math.sin(a) * out; return [x + c * Math.cos(yaw) + s * Math.sin(yaw), up, z - c * Math.sin(yaw) + s * Math.cos(yaw)] }
  const lit = (d.glowClerestory ?? true) && d.drumHeight >= 3.2
  for (let i = 0; i < sides; i++) {
    const a = i / sides * TAU, b = (i + 1) / sides * TAU, mid = (a + b) / 2, mx = Math.abs(Math.cos(mid) * r), mz = Math.abs(Math.sin(mid) * r), out = r * 0.45
    const open = wide > 0 && high > 0 && ((mx < wide && mz > out) || ((d.portalAxes ?? 4) === 4 && mz < wide && mx > out))
    const from = open ? Math.min(top - 0.8, y + high) : y - 0.5
    if (top - from > 0.25) m.addQuad('shell', at(a, r, from), at(a, r, top), at(b, r, top), at(b, r, from))
    if (lit) m.addQuad('glow', at(a + (b - a) * 0.24, r + 0.12, top - Math.min(2.6, d.drumHeight * 0.46)), at(a + (b - a) * 0.24, r + 0.12, top - 0.75), at(a + (b - a) * 0.76, r + 0.12, top - 0.75), at(a + (b - a) * 0.76, r + 0.12, top - Math.min(2.6, d.drumHeight * 0.46)))
  }
  m.addTorusRing('accent', x, top - 0.12, z, r + 0.22, 0.28, sides)
  m.lathe(d.domeRole ?? 'shell', x, z, onion(d.swell ?? 1.18).map(([up, out]) => [top + up * d.domeHeight, out * r]), 12)
  // The finial, and the light at its tip.
  const apex = top + d.domeHeight, tall = Math.max(2.6, d.finialHeight ?? r * 0.52)
  m.addCylinder('accent', x, apex - 0.3, z, r * 0.14, r * 0.04, 0.85, 6)
  m.addCylinder('accent', x, apex + 0.3, z, 0.22, 0.05, tall, 5)
  m.addTorusRing('glow', x, apex + tall * 0.82, z, Math.max(0.7, r * 0.09), 0.11, 8)
  m.addCylinder('glow', x, apex + tall * 0.84, z, 0.16, 0.02, tall * 0.22, 5)
}

function addOgeeArch(m: FarStandingBuilder, a: OgeeArchSpec, foot: Foot): void {
  const c = Math.cos(a.yaw), s = Math.sin(a.yaw), deep = a.depth / 2, framed = a.pishtaq ?? true, spring = a.height * 0.5, outer = a.halfSpan + a.frameWidth
  const top = a.height + a.frameWidth * (framed ? 1.05 : 0.55), face = deep * 0.88, pieces = 5
  const at = (x: number, y: number, z: number): V3 => [a.x + x * c + z * s, a.y + y, a.z - x * s + z * c]
  const curve = (u: number): [number, number] => {
    const pinch = Math.sin(u * Math.PI) * (u > 0.52 ? -0.14 * a.halfSpan * ((u - 0.52) / 0.48) : (a.horseshoe ? 0.07 : 0.02) * a.halfSpan)
    return [Math.max(0, Math.cos(u * Math.PI / 2) * a.halfSpan + pinch), spring + (a.height - spring) * (Math.sin(u * Math.PI / 2) * 0.72 + u * 0.28)]
  }
  for (const side of [-1, 1]) {
    const [x, , z] = at(side * (a.halfSpan + a.frameWidth / 2), 0, 0), bottom = a.y <= 1.5 ? foot(x, z, a.y - 1.5) : a.y - 1.5, tall = Math.max(0.2, a.y + spring - bottom)
    m.box('shell', [x, bottom + tall / 2, z], a.frameWidth / 2, tall / 2, deep, a.yaw)
    for (let i = 0; i < pieces; i++) {
      const [x0, y0] = curve(i / pieces), [x1, y1] = curve((i + 1) / pieces)
      m.addQuad('shell', at(side * x0, y0, -deep), at(side * x0, y0, deep), at(side * x1, y1, deep), at(side * x1, y1, -deep))
      for (const f of [-face, face]) m.addQuad(framed ? 'trim' : 'shell', at(side * x0, y0, f), at(side * (framed ? x0 : x0 + a.frameWidth * 0.85), framed ? top : y0 + a.frameWidth * 0.75, f), at(side * (framed ? x1 : x1 + a.frameWidth * 0.85), framed ? top : y1 + a.frameWidth * 0.75, f), at(side * x1, y1, f))
    }
    if (!framed) continue
    for (const f of [-face, face]) m.addQuad('trim', at(side * a.halfSpan, spring, f), at(side * outer, spring, f), at(side * outer, top, f), at(side * a.halfSpan, top, f))
    m.box('shell', at(side * (outer - 0.35), (top + spring) / 2, 0), 0.45, (top - spring) / 2, deep + 0.12, a.yaw)
  }
  if (!framed) return
  m.box('shell', at(0, top + 0.45, 0), outer + 0.55, 0.55, deep + 0.25, a.yaw)
  m.box('accent', at(0, top + 1.05, 0), outer + 0.72, 0.18, deep + 0.34, a.yaw)
}

function addMinaret(m: FarStandingBuilder, s: MinaretSpireSpec, foot: Foot): void {
  const { x, y, z, baseRadius: r, height: h } = s, plinth = Math.min(6, h * 0.14), bottom = y <= 1.5 ? foot(x, z, y - 5.5) : y - 1.5
  const from = y + plinth, lantern = Math.max(4.2, h * 0.11), tall = h - plinth - lantern, top = r * 0.58, at = (t: number): number => r + (top - r) * t
  m.addCylinder('shell', x, bottom, z, r * 1.48, r * 1.28, y + plinth - bottom, 8)
  m.addCylinder('shell', x, from, z, r * 0.98, top * 0.98, tall, 8)
  for (let b = 0; b < s.balconies; b++) {
    const t = 0.44 + b / Math.max(1, s.balconies) * 0.46, up = from + tall * t, out = at(t) * 1.62
    m.lathe('trim', x, z, [[up - 1.15, at(t) * 1.02], [up, out]], 8)
    m.addCylinder('accent', x, up, z, out, out * 1.02, 0.95, 8)
  }
  const pavilion = from + tall, wide = top * 1.28
  m.addCylinder('accent', x, pavilion - 0.35, z, wide * 1.15, wide * 1.15, 0.35, 8)
  m.addCylinder('glow', x, pavilion + 0.35, z, wide * 0.48, wide * 0.42, lantern - 0.7, 6)
  addOnionDome(m, { kind: 'onion-dome', x, y: pavilion + lantern, z, radius: wide * 1.02, domeHeight: wide * 2.1, drumHeight: 0.75, ribs: 12, swell: 1.2, finialHeight: s.finialHeight ?? h * 0.16, domeRole: 'trim', glowClerestory: false })
  for (let i = 0; i < s.haloRings; i++) {
    const t = 0.58 + i / Math.max(1, s.haloRings) * 0.38
    m.addTorusRing('glow', x, from + tall * t, z, at(t) * 1.95, 0.14, 10)
  }
}
