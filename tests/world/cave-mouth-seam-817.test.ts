/**
 * The bug this holds off: a hole in the ground at a cave mouth (#817).
 *
 * The owner, 24 December 2026, Arriquis Tropic 751482: "we still have a missing triangle right in
 * the center here behind the buggy". A hole in the ground shows sky to the eye and gives a wheel
 * nothing to stand on, so it is a player fault in the drawn mesh and in the collider alike.
 *
 * Every mouth of every cave on a spread of planets and seeds is walked two ways, at both of the
 * cave's levels of detail:
 *
 *  1. Sight lines. From eyes standing in the open in front of the mouth, lines are drawn to a grid
 *     of points across the threshold, the jambs and the brow. The ground is closed when every line
 *     first meets the front of a surface. A line that first meets the back of one, or meets nothing
 *     and ends under the hill, went through a hole. Plumb lines dropped over the same grid must meet
 *     something: a column with no surface at all is a hole right through the world.
 *  2. The seam itself, on caves cut as real openings. The edge where the cave's mesh ends and the
 *     ground's begins must be the same edge in both: every open edge of one is an open edge of the
 *     other between the same two points, to the bit. That is watertight by construction, so it is
 *     checked exactly, with no tolerance, for the drawn mesh and for the collider.
 *
 * MIRA_SEAM_REPORT=1 prints where each fault is instead of only counting them.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { insetHoleCells } from '../../src/world/terrain/terrainInsets'
import { buildCavernVolume, type CavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { type CavernPlacement, centreline, floorAt, isSpringOutlet, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { isSeaCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import { applyRealHoleOpenings, realHoleSkinFor, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'

const REPORT = process.env.MIRA_SEAM_REPORT === '1'

afterAll(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function buildWorld(planet: string, seed: number, nameSeed = 1): TerrainData {
  applyPlanet(planet, seed, { nameSeed, fresh: true })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, { ...currentTerrainSettings(), caves: 1 })
  applyRealHoleOpenings(data)
  return data
}

/** What kind of cave a placement is, as the issue lists them. */
function kindOf(c: CavernPlacement): string {
  if (isSeaCavern(c)) return 'sea-cave'
  if (isSpringOutlet(c)) return 'spring-outlet'
  if (c.shelter) return 'cliff-shelter'
  return c.kind ?? (c.through ? 'through-tunnel' : 'cavern')
}

/** A triangle soup in world metres with a coarse plan grid over it, for sight lines. */
class Soup {
  readonly tris: number[] = []
  /** Which mesh each triangle came from, for the report. */
  readonly tags: string[] = []
  tag = 'terrain'
  private bins = new Map<number, number[]>()
  private static readonly BIN = 2
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number): void {
    const t = this.tris.length / 9
    this.tris.push(ax, ay, az, bx, by, bz, cx, cy, cz)
    this.tags.push(this.tag)
    const B = Soup.BIN
    const i0 = Math.floor(Math.min(ax, bx, cx) / B), i1 = Math.floor(Math.max(ax, bx, cx) / B)
    const j0 = Math.floor(Math.min(az, bz, cz) / B), j1 = Math.floor(Math.max(az, bz, cz) / B)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const key = (i + 32768) * 65536 + (j + 32768)
      let list = this.bins.get(key)
      if (!list) this.bins.set(key, list = [])
      list.push(t)
    }
  }
  addMesh(tag: string, positions: ArrayLike<number>, indices: ArrayLike<number>, ox: number, oz: number): void {
    this.tag = tag
    for (let k = 0; k < indices.length; k += 3) {
      const a = indices[k] * 3, b = indices[k + 1] * 3, c = indices[k + 2] * 3
      this.add(positions[a] + ox, positions[a + 1], positions[a + 2] + oz, positions[b] + ox, positions[b + 1], positions[b + 2] + oz,
        positions[c] + ox, positions[c + 1], positions[c + 2] + oz)
    }
  }
  /**
   * The first surface a line from (ox, oy, oz) along the unit direction meets between `near` and `far`
   * metres: its distance, whether its front is toward the line's start, and the mesh it belongs to.
   * Null when it meets nothing.
   */
  cast(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, far: number, near = 1e-4): { t: number; front: boolean; tag: string } | null {
    const B = Soup.BIN
    let bestT = Infinity, bestFront = false, bestTri = -1
    const seen = new Set<number>()
    // Walk the plan bins the line passes over, in steps no longer than a bin.
    const planLen = Math.hypot(dx, dz) * far
    const steps = Math.max(1, Math.ceil(planLen / (B * 0.5)))
    let lastKey = NaN
    for (let s = 0; s <= steps; s++) {
      const u = (s / steps) * far
      if (u > bestT + B * 2) break
      const key = (Math.floor((ox + dx * u) / B) + 32768) * 65536 + (Math.floor((oz + dz * u) / B) + 32768)
      if (key === lastKey) continue
      lastKey = key
      // A line can clip a neighbouring bin between two steps: take the bins round it too.
      const bi = Math.floor((ox + dx * u) / B), bj = Math.floor((oz + dz * u) / B)
      for (let nj = bj - 1; nj <= bj + 1; nj++) for (let ni = bi - 1; ni <= bi + 1; ni++) {
        const list = this.bins.get((ni + 32768) * 65536 + (nj + 32768))
        if (!list) continue
        for (const t of list) {
          if (seen.has(t)) continue
          seen.add(t)
          const T = this.tris, o = t * 9
          const e1x = T[o + 3] - T[o], e1y = T[o + 4] - T[o + 1], e1z = T[o + 5] - T[o + 2]
          const e2x = T[o + 6] - T[o], e2y = T[o + 7] - T[o + 1], e2z = T[o + 8] - T[o + 2]
          const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x
          const det = e1x * px + e1y * py + e1z * pz
          if (Math.abs(det) < 1e-12) continue
          const inv = 1 / det
          const sx = ox - T[o], sy = oy - T[o + 1], sz = oz - T[o + 2]
          const bu = (sx * px + sy * py + sz * pz) * inv
          if (bu < -1e-7 || bu > 1 + 1e-7) continue
          const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x
          const bv = (dx * qx + dy * qy + dz * qz) * inv
          if (bv < -1e-7 || bu + bv > 1 + 1e-7) continue
          const dist = (e2x * qx + e2y * qy + e2z * qz) * inv
          if (dist <= near || dist > far || dist >= bestT) continue
          bestT = dist
          bestTri = t
          // Front faces are wound counter-clockwise seen from the air: det > 0 means the line meets the front.
          bestFront = det > 0
        }
      }
    }
    return bestT < Infinity ? { t: bestT, front: bestFront, tag: this.tags[bestTri] } : null
  }
}

interface Mouth { x: number; z: number; outX: number; outZ: number; floor: number; half: number; height: number }

/** Where a cave opens to the air, and which way is out. */
function mouthsOf(c: CavernPlacement): Mouth[] {
  const w = { x: 0, z: 0 }
  const out: Mouth[] = []
  toWorld(c, c.portal, centreline(c, c.portal), w)
  out.push({ x: w.x, z: w.z, outX: -c.dirX, outZ: -c.dirZ, floor: floorAt(c, c.portal), half: c.tunnelHalf, height: c.tunnelHeight })
  if (c.through && c.exitPortal !== undefined) {
    toWorld(c, c.exitPortal, centreline(c, c.exitPortal), w)
    out.push({ x: w.x, z: w.z, outX: c.dirX, outZ: c.dirZ, floor: floorAt(c, c.exitPortal), half: c.tunnelHalf, height: c.tunnelHeight })
  }
  return out
}

interface Fault { kind: 'see-through' | 'no-ground'; x: number; y: number; z: number; what?: string }

/**
 * Two skins lying on each other (a floor over the bed it was cut into) show the lower one's back for
 * a few centimetres before the upper one's front. The eye never sees that: only a back with nothing
 * drawn this close behind it is a way through.
 */
const LAP = 0.75

/** Everything drawn round one cave: the terrain's cells that no cave draws itself, and the cave's own meshes. */
function soupFor(data: TerrainData, c: CavernPlacement, volume: CavernVolume, holes: Uint8Array | null, collider: boolean): Soup {
  const soup = new Soup()
  const n = data.resolution, cells = n - 1, cell = data.cell, half = data.size / 2, h = data.heights
  const reach = c.clearRadius + 40
  const ix0 = Math.max(0, Math.floor((c.centreX - reach + half) / cell)), ix1 = Math.min(cells - 1, Math.ceil((c.centreX + reach + half) / cell))
  const iz0 = Math.max(0, Math.floor((c.centreZ - reach + half) / cell)), iz1 = Math.min(cells - 1, Math.ceil((c.centreZ + reach + half) / cell))
  const own = c.realHole ? realHoleSkinFor(data, c)?.insetCells : null
  for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
    // A cell this cave draws itself is left to its meshes. A cell another cave draws is stood in for
    // by the plain grid: this walk is about one cave at a time.
    const mine = own
      ? ix >= own.ix0 && iz >= own.iz0 && ix < own.ix0 + own.cellsX && iz < own.iz0 + own.cellsZ && own.cells[(iz - own.iz0) * own.cellsX + ix - own.ix0] === 1
      : false
    if (mine) continue
    if (!c.realHole && !collider && holes && holes[iz * cells + ix]) {
      // Carved caves: the grid under a cell the cave covers is hidden, the cave's own ground mesh draws it.
      continue
    }
    const x0 = -half + ix * cell, z0 = -half + iz * cell, i = iz * n + ix
    soup.add(x0, h[i], z0, x0, h[i + n], z0 + cell, x0 + cell, h[i + 1], z0)
    soup.add(x0 + cell, h[i + 1], z0, x0, h[i + n], z0 + cell, x0 + cell, h[i + n + 1], z0 + cell)
  }
  if (collider) {
    // Physics: the ground's own triangles for a real opening (collider.ts uses the skin as built), and the cave's list.
    if (c.realHole) {
      const skin = realHoleSkinFor(data, c)
      if (skin) soup.addMesh('ring', skin.positions, skin.indices, 0, 0)
    }
    soup.addMesh('cave collider', volume.collider.vertices, volume.collider.indices, c.centreX, c.centreZ)
  } else {
    soup.addMesh('cave ground', volume.ground.positions, volume.ground.indices, c.centreX, c.centreZ)
    soup.addMesh('cave rock', volume.rock.positions, volume.rock.indices, c.centreX, c.centreZ)
  }
  return soup
}

/** Walk one mouth with sight lines and plumb lines. */
function walkMouth(data: TerrainData, soup: Soup, m: Mouth, c: CavernPlacement): Fault[] {
  const faults: Fault[] = []
  const latX = -m.outZ, latZ = m.outX
  const span = Math.min(9, m.half + 4)
  const step = 0.25
  // Eyes in the open in front of the mouth: low and high, left, centre and right.
  const eyes: [number, number, number][] = []
  for (const side of [-1, 0, 1]) for (const up of [1.6, 6.5]) {
    const ex = m.x + m.outX * (span + 4) + latX * side * (m.half + 1.5), ez = m.z + m.outZ * (span + 4) + latZ * side * (m.half + 1.5)
    const ey = Math.max(terrainSurfaceAt(data, ex, ez), m.floor) + up
    // An eye stands in the open. One buried in rock (a sea cave's mouth under its own cliff) sees the
    // back of everything, which says nothing about the join: the first thing over it is a back face.
    const above = soup.cast(ex, ey, ez, 0, 1, 0, 400)
    if (above && !above.front) continue
    eyes.push([ex, ey, ez])
  }
  // No eye in the open is a mouth this walk cannot see: said, never passed in silence.
  if (!eyes.length) faults.push({ kind: 'see-through', x: m.x, y: m.floor, z: m.z, what: 'no eye in the open before this mouth' })
  // What is drawn round the cave ends here (soupFor): a line is judged only as far as that.
  const reach = c.clearRadius + 40
  for (let a = -span; a <= span; a += step) for (let b = -span; b <= span; b += step) {
    // Off the lattice lines, so no line runs exactly along a shared edge.
    const x = m.x + m.outX * (a + 0.0371) + latX * (b + 0.0113), z = m.z + m.outZ * (a + 0.0371) + latZ * (b + 0.0113)
    const ground = terrainSurfaceAt(data, x, z)
    // Plumb line from well over the hill: some surface must be under every point.
    if (!soup.cast(x, ground + 60, z, 0, -1, 0, 400)) faults.push({ kind: 'no-ground', x, y: ground, z })
    // Sight lines to the ground here and to floor level here.
    for (const ty of [ground, m.floor + 0.05]) {
      for (const [ex, ey, ez] of eyes) {
        const dx = x - ex, dy = ty - ey, dz = z - ez
        const len = Math.hypot(dx, dy, dz)
        if (len < 2) continue
        const ux = dx / len, uy = dy / len, uz = dz / len
        const hit = soup.cast(ex, ey, ez, ux, uy, uz, 300)
        if (hit) {
          if (!hit.front) {
            const behind = soup.cast(ex, ey, ez, ux, uy, uz, hit.t + LAP, hit.t + 1e-3)
            if (!behind || !behind.front) {
              const hx = ex + ux * hit.t, hy = ey + uy * hit.t, hz = ez + uz * hit.t
              const over = hy - terrainSurfaceAt(data, hx, hz)
              faults.push({ kind: 'see-through', x: hx, y: hy, z: hz, what: `back of ${hit.tag} ${over > 0.3 ? 'over' : over < -0.3 ? 'under' : 'at'} the ground${behind ? ', another back behind it' : ', nothing close behind it'}` })
            }
          }
          continue
        }
        // Nothing met: fair only if the line ends in the open (out of a through tunnel's far mouth, or
        // over a crest and on). It ends where the drawn ground ends: beyond that there is nothing to meet.
        let far = 300
        if (ux > 1e-9) far = Math.min(far, (c.centreX + reach - ex) / ux); else if (ux < -1e-9) far = Math.min(far, (c.centreX - reach - ex) / ux)
        if (uz > 1e-9) far = Math.min(far, (c.centreZ + reach - ez) / uz); else if (uz < -1e-9) far = Math.min(far, (c.centreZ - reach - ez) / uz)
        far = Math.max(0, far - 1)
        const fx = ex + ux * far, fy = ey + uy * far, fz = ez + uz * far
        if (fy < terrainSurfaceAt(data, fx, fz) - 0.5) faults.push({ kind: 'see-through', x, y: ty, z, what: 'nothing met' })
      }
    }
  }
  return faults
}

/**
 * Open edges of a triangle list (edges with one triangle), keyed by their two end points: to the bit
 * with `grain` 0, or rounded to `grain` metres where the two lists are kept in different frames.
 */
function openEdges(positions: ArrayLike<number>, indices: ArrayLike<number>, ox: number, oz: number, grain: number, drop?: (i: number) => boolean): Map<string, number> {
  const f = new Float32Array(3)
  const keyOf = (i: number): string => {
    if (grain > 0) {
      return `${Math.round((positions[i * 3] + ox) / grain)},${Math.round(positions[i * 3 + 1] / grain)},${Math.round((positions[i * 3 + 2] + oz) / grain)}`
    }
    f[0] = positions[i * 3]; f[1] = positions[i * 3 + 1]; f[2] = positions[i * 3 + 2]
    return `${f[0]},${f[1]},${f[2]}`
  }
  const count = new Map<string, number>()
  for (let k = 0; k < indices.length; k += 3) {
    for (let e = 0; e < 3; e++) {
      const a = indices[k + e], b = indices[k + (e + 1) % 3]
      if (drop && drop(a) && drop(b)) continue
      const ka = keyOf(a), kb = keyOf(b)
      if (ka === kb) continue
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
      count.set(key, (count.get(key) ?? 0) + 1)
    }
  }
  for (const [k, v] of count) if (v !== 1) count.delete(k)
  return count
}

/** The owner's world first, then two seeds on every planet kind. */
const WORLDS: readonly (readonly [string, number, number])[] = [
  ['archipelago', 751482, 653362085],
  ...['alpine', 'archipelago', 'ares', 'badlands', 'desert', 'ice', 'moon', 'obsidian', 'swamp', 'volcanic']
    .flatMap(p => [[p, 1, 1], [p, 680636, 1]] as [string, number, number][]),
]

const kindsSeen = new Set<string>()

describe('a hole in the ground at a cave mouth (#817)', () => {
  for (const [planet, seed, nameSeed] of WORLDS) {
    it(`${planet} ${seed}: every mouth is closed to the eye and to a wheel, at both levels of detail`, { timeout: 600_000 }, () => {
      const data = buildWorld(planet, seed, nameSeed)
      const holes = insetHoleCells(data)
      const lines: string[] = []
      let faultCount = 0, seamFaults = 0
      // Caves that share cells divide one seam between them: their edges are laid together, in the
      // world's frame, and an edge two of them leave open is closed by the pair.
      const clusters = new Map<string, { ground: Map<string, number>; cave: Map<string, number> }>()
      const toggle = (into: Map<string, number>, from: Map<string, number>) => {
        for (const k of from.keys()) { if (into.has(k)) into.delete(k); else into.set(k, 1) }
      }
      for (const c of data.caverns ?? []) {
        const kind = kindOf(c)
        kindsSeen.add(kind)
        for (const voxel of [1, 2] as const) {
          const volume = buildCavernVolume(data, c, voxel)
          for (const collider of [false, true]) {
            // The far level is only ever drawn: physics stands on the near one.
            if (collider && voxel === 2) continue
            const soup = soupFor(data, c, volume, holes, collider)
            for (const m of mouthsOf(c)) {
              const faults = walkMouth(data, soup, m, c)
              faultCount += faults.length
              if (faults.length) {
                const f = faults[0]
                lines.push(`${planet} ${seed} ${kind} mouth (${m.x.toFixed(1)}, ${m.floor.toFixed(1)}, ${m.z.toFixed(1)}) ${voxel} m ${collider ? 'collider' : 'drawn'}: `
                  + `${faults.filter(q => q.kind === 'see-through').length} see-through, ${faults.filter(q => q.kind === 'no-ground').length} no-ground; `
                  + `first ${f.kind} at (${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)})`)
                if (REPORT) {
                  const by = new Map<string, number>()
                  for (const q of faults) by.set(q.what ?? q.kind, (by.get(q.what ?? q.kind) ?? 0) + 1)
                  lines.push(`    ${[...by].map(([k, v]) => `${k}: ${v}`).join(', ')}`)
                  for (const q of faults.filter(q => q.kind === 'no-ground').slice(0, 8)) lines.push(`    no-ground (${q.x.toFixed(2)}, ${q.y.toFixed(2)}, ${q.z.toFixed(2)})`)
                  for (const q of faults.filter(q => q.kind === 'see-through').slice(0, 6)) lines.push(`    ${q.what} (${q.x.toFixed(2)}, ${q.y.toFixed(2)}, ${q.z.toFixed(2)})`)
                }
              }
            }
          }
          // The seam itself, where the cave is a real opening: the same open edges on both sides.
          if (c.realHole) {
            const skin = realHoleSkinFor(data, c)!
            for (const collider of [false, true]) {
              if (collider && voxel === 2) continue
              if (skin.partners.length) {
                const id = `${Math.min(skin.index, ...skin.partners)} ${voxel} m ${collider ? 'collider' : 'drawn'}`
                let group = clusters.get(id)
                if (!group) clusters.set(id, group = { ground: new Map(), cave: new Map() })
                toggle(group.ground, collider
                  ? openEdges(skin.positions, skin.indices, 0, 0, 1e-3, i => skin.boundaryVertices[i] === 1)
                  : openEdges(volume.ground.positions, volume.ground.indices, c.centreX, c.centreZ, 1e-3, i => skin.boundaryVertices[i] === 1))
                toggle(group.cave, collider
                  ? openEdges(volume.collider.vertices, volume.collider.indices, c.centreX, c.centreZ, 1e-3)
                  : openEdges(volume.rock.positions, volume.rock.indices, c.centreX, c.centreZ, 1e-3))
                continue
              }
              // The ground's outer loop is the join with the terrain's own grid, not with the cave.
              // Drawn, both meshes are kept in the cave's own frame and must agree to the bit. The two
              // colliders are kept in different frames (the terrain's chunks, the cave's centre), so
              // they are compared to a tenth of a millimetre.
              const groundOpen = collider
                ? openEdges(skin.positions, skin.indices, 0, 0, 1e-4, i => skin.boundaryVertices[i] === 1)
                : openEdges(volume.ground.positions, volume.ground.indices, 0, 0, 0, i => skin.boundaryVertices[i] === 1)
              const caveOpen = collider
                ? openEdges(volume.collider.vertices, volume.collider.indices, c.centreX, c.centreZ, 1e-4)
                : openEdges(volume.rock.positions, volume.rock.indices, 0, 0, 0)
              let unmatched = 0
              const onlyGround: string[] = [], onlyCave: string[] = []
              for (const k of groundOpen.keys()) if (!caveOpen.has(k)) { unmatched++; onlyGround.push(k) }
              for (const k of caveOpen.keys()) if (!groundOpen.has(k)) { unmatched++; onlyCave.push(k) }
              if (unmatched) {
                seamFaults += unmatched
                lines.push(`${planet} ${seed} ${kind} at (${c.centreX.toFixed(0)}, ${c.centreZ.toFixed(0)}) ${voxel} m ${collider ? 'collider' : 'drawn'}: `
                  + `${unmatched} seam edges not shared (ground open ${groundOpen.size}, cave open ${caveOpen.size})`)
                if (REPORT) {
                  // Drawn edges are in the cave's frame: add its centre to read them in the world.
                  lines.push(`    centre (${c.centreX}, ${c.centreZ}); ground only ${onlyGround.length}, cave only ${onlyCave.length}`)
                  for (const k of onlyGround.slice(0, 8)) lines.push(`    ground only ${k}`)
                  for (const k of onlyCave.slice(0, 12)) lines.push(`    cave only ${k}`)
                  // Which of the cave's own cells its mesh left empty, and how low its rock goes: a cell
                  // with no cave triangle over it is a cell the mesher did not reach.
                  if (!collider) {
                    const cells = skin.insetCells, cell = data.cell, half = data.size / 2
                    const hits = new Uint32Array(cells.cellsX * cells.cellsZ)
                    const rp = volume.rock.positions, ri = volume.rock.indices
                    let yLo = Infinity, yHi = -Infinity
                    for (let i = 1; i < rp.length; i += 3) { if (rp[i] < yLo) yLo = rp[i]; if (rp[i] > yHi) yHi = rp[i] }
                    for (let t = 0; t < ri.length; t += 3) {
                      const a = ri[t] * 3, b = ri[t + 1] * 3, d = ri[t + 2] * 3
                      const mx = (rp[a] + rp[b] + rp[d]) / 3 + c.centreX, mz = (rp[a + 2] + rp[b + 2] + rp[d + 2]) / 3 + c.centreZ
                      const ix = Math.floor((mx + half) / cell) - cells.ix0, iz = Math.floor((mz + half) / cell) - cells.iz0
                      if (ix >= 0 && iz >= 0 && ix < cells.cellsX && iz < cells.cellsZ) hits[iz * cells.cellsX + ix]++
                    }
                    lines.push(`    cave rock y ${yLo.toFixed(2)} to ${yHi.toFixed(2)}, floor ${c.y.toFixed(2)}; cells from (${cells.ix0}, ${cells.iz0}), ${cells.cellsX} by ${cells.cellsZ}`)
                    for (let iz = 0; iz < cells.cellsZ; iz++) {
                      for (let ix = 0; ix < cells.cellsX; ix++) {
                        const k = iz * cells.cellsX + ix
                        if (skin.changedMask[k] !== 1 || hits[k] > 4) continue
                        const x0 = (cells.ix0 + ix) * cell - half, z0 = (cells.iz0 + iz) * cell - half
                        const hs = [terrainSurfaceAt(data, x0, z0), terrainSurfaceAt(data, x0 + cell, z0), terrainSurfaceAt(data, x0, z0 + cell), terrainSurfaceAt(data, x0 + cell, z0 + cell)]
                        lines.push(`    changed cell (${x0}, ${z0}) to (${x0 + cell}, ${z0 + cell}) has ${hits[k]} cave triangles; ground ${Math.min(...hs).toFixed(2)} to ${Math.max(...hs).toFixed(2)}`)
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
      for (const [id, group] of clusters) {
        const onlyGround = [...group.ground.keys()].filter(k => !group.cave.has(k))
        const onlyCave = [...group.cave.keys()].filter(k => !group.ground.has(k))
        if (!onlyGround.length && !onlyCave.length) continue
        seamFaults += onlyGround.length + onlyCave.length
        lines.push(`${planet} ${seed} caves sharing cells, from cave ${id}: ${onlyGround.length + onlyCave.length} seam edges not shared `
          + `(ground only ${onlyGround.length}, cave only ${onlyCave.length}; keys are world millimetres)`)
        if (REPORT) {
          for (const k of onlyGround.slice(0, 8)) lines.push(`    ground only ${k}`)
          for (const k of onlyCave.slice(0, 12)) lines.push(`    cave only ${k}`)
        }
      }
      if (lines.length) console.log(lines.join('\n'))
      expect(faultCount, `lines of sight through the ground, or columns with no ground, at cave mouths on ${planet} ${seed}`).toBe(0)
      expect(seamFaults, `seam edges the cave and the ground do not share on ${planet} ${seed}`).toBe(0)
    })
  }

  it('walked every kind of cave the game places', () => {
    // If a kind stops appearing in these worlds, the walk above no longer covers it: pick seeds that have it.
    for (const kind of ['cavern', 'through-tunnel', 'burrow', 'sea-cave', 'spring-outlet']) {
      expect([...kindsSeen], `kinds walked: ${[...kindsSeen].join(', ')}`).toContain(kind)
    }
  })
})
