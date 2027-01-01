/**
 * Fire's eruption history (#685): where the ground came from, read off the real terrain and the
 * world's own lava, so a player can see the planet's story in its ground.
 *
 * Three deposits, oldest first, each laid over the one before:
 *
 * 1. Old ash (`ash`): fall from the main volcano and its cones, thinning with distance and carried
 *    downwind (the world's own wind), shed off steep slopes and pooled in hollows.
 * 2. Folded glass (`glass`): obsidian aprons at a few selected hot vents, pushed a little way
 *    downhill and folded into ropy bands (the shader draws the bands from `phase`).
 * 3. Young basalt (`basalt`): tongues traced from those vents by steepest descent over the actual
 *    heights, widening as they run, plus older levees along the existing lava rivers whose channels
 *    earlier flows also used. Basalt covers glass and ash; live lava covers everything.
 *
 * Nothing here changes relief: the pass reads `heights`, `lava`, `vents` and the layout and writes
 * only `data.fireHistory`. Every distance wraps across the toroidal tile, and the grid is periodic,
 * so the field joins seamlessly at the tile edge. Each traced flow and selected vent is kept in
 * `sources`, so where any patch came from can be checked.
 *
 * Only Fire (look 0) has a history; every other world gets none and pays nothing.
 */
import type { TerrainData, TerrainPass } from './generate'
import { LOOK_KALRAITH } from './regionalGeology'
import { wrapDelta } from './landforms'
import { HeightSampler } from './sampler'
import { rng, subSeed } from './noise'

/** Metres per history texel. 8 m keeps a 4 km tile at 512 texels (1 MiB of RGBA bytes). */
export const FIRE_HISTORY_CELL = 8

export interface FireHistorySource {
  /** `vent`: a selected hot vent and the basalt tongue traced from it. `river`: levees of an existing lava river. */
  kind: 'vent' | 'river'
  /** Index into `data.vents` for a vent, into `data.lava.rivers` for a river. */
  index: number
  x: number
  z: number
  /** Ground height at the source itself (a vent: under the vent; a river: its first point's surface). */
  y: number
  /**
   * A vent's trace starts on the history grid at the texel nearest the vent: the ground height there.
   * It can differ from `y` by the slope across half a texel, either way; the trace runs downhill
   * from here, never from `y`.
   */
  startY?: number
  /** Metres of flow traced (vent) or of river followed (river). */
  length: number
  /** The height of the last sample: a vent's last traced texel, a river's last point. Not clamped. */
  endY: number
  /**
   * Why a vent trace stopped: a hollow with no lower neighbour, the sea, or its full length. A trace
   * may run down an existing lava channel; the live lava still covers the deposit there.
   */
  end?: 'basin' | 'sea' | 'length'
  /** Distinct texels reached by this source, including overlaps with earlier flows. */
  texels: number
  /** A vent's traced flow, x, y, z per step from the vent down: the provenance of its basalt. */
  path?: Float32Array
}

export interface FireHistory {
  /** Texels per side; the grid covers the whole tile and wraps. */
  n: number
  /** Metres per texel. */
  cell: number
  /** World tile size in metres. */
  size: number
  /**
   * RGBA bytes per texel, row major with z rows, texel (i, j) centred at
   * (-size/2 + (i + 0.5) * cell, -size/2 + (j + 0.5) * cell):
   * R old ash, G folded glass, B young basalt, A phase (glass: distance out from its vent over the
   * apron radius; basalt: distance down its flow over the flow's length).
   */
  texels: Uint8Array
  /** Every selected vent and traced flow, in the order laid. */
  sources: FireHistorySource[]
}

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (lo: number, hi: number, x: number): number => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/** At most this many vents get a glass apron and a basalt tongue. */
const MAX_SELECTED = 5
/** Selected vents stay at least this far apart, so each tells its own story. */
const VENT_SPACING = 140
/** A traced basalt flow stops after this many metres. */
const FLOW_MAX = 640

/** Build the history for a generated world, or null when the world is not Fire. */
export function buildFireHistory(data: TerrainData): FireHistory | null {
  if (data.settings.look !== LOOK_KALRAITH) return null
  const size = data.size
  const n = Math.max(16, Math.round(size / FIRE_HISTORY_CELL))
  const cell = size / n
  const half = size / 2
  const texels = n * n
  const ash = new Float32Array(texels)
  const glass = new Float32Array(texels)
  const basalt = new Float32Array(texels)
  const phase = new Float32Array(texels)
  const covered = new Uint8Array(texels)
  const sources: FireHistorySource[] = []
  const sampler = new HeightSampler(data)
  const xs = (i: number) => -half + (i + 0.5) * cell
  const wrapIdx = (i: number) => ((i % n) + n) % n

  // Ground height per texel, from the real terrain.
  const hg = new Float32Array(texels)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) hg[j * n + i] = sampler.heightAt(xs(i), xs(j))
  const h = (i: number, j: number) => hg[wrapIdx(j) * n + wrapIdx(i)]

  // Live lava covers every deposit, at its nominal footprint: the lake and pools inside their radius,
  // each river within half its width of its centreline. Exact wrapped distances, no disc chains.
  const { lake, pools, rivers } = data.lava
  const coverDisc = (x: number, z: number, r: number) => {
    const ci = Math.round((x + half) / cell - 0.5), cj = Math.round((z + half) / cell - 0.5)
    const k = Math.ceil(r / cell) + 1
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) {
      const i = wrapIdx(ci + di), j = wrapIdx(cj + dj)
      if (Math.hypot(wrapDelta(xs(i), x, size), wrapDelta(xs(j), z, size)) <= r) covered[j * n + i] = 1
    }
  }
  if (lake) coverDisc(lake.x, lake.z, lake.radius)
  for (const p of pools) coverDisc(p.x, p.z, p.radius)
  /** Every texel within `r` of the segment a-b: exact distance to the segment, searched in its bounding box. */
  const coverSegment = (ax: number, az: number, bx: number, bz: number, r: number) => {
    const ex = wrapDelta(bx, ax, size), ez = wrapDelta(bz, az, size), len2 = ex * ex + ez * ez
    const i0 = Math.floor((ax + Math.min(0, ex) - r + half) / cell - 0.5), i1 = Math.ceil((ax + Math.max(0, ex) + r + half) / cell - 0.5)
    const j0 = Math.floor((az + Math.min(0, ez) - r + half) / cell - 0.5), j1 = Math.ceil((az + Math.max(0, ez) + r + half) / cell - 0.5)
    for (let jj = j0; jj <= j1; jj++) for (let ii = i0; ii <= i1; ii++) {
      const i = wrapIdx(ii), j = wrapIdx(jj)
      const px = wrapDelta(xs(i), ax, size), pz = wrapDelta(xs(j), az, size)
      const t = len2 > 0 ? Math.max(0, Math.min(1, (px * ex + pz * ez) / len2)) : 0
      if (Math.hypot(px - ex * t, pz - ez * t) <= r) covered[j * n + i] = 1
    }
  }
  for (const r of rivers) {
    const pts = r.points
    if (pts.length === 1) coverDisc(pts[0].x, pts[0].z, r.width * 0.5)
    for (let s = 0; s + 1 < pts.length; s++) coverSegment(pts[s].x, pts[s].z, pts[s + 1].x, pts[s + 1].z, r.width * 0.5)
  }
  /** True when (x, z) is under the summit lake or a pool: a vent there would erupt into lava. */
  const inStandingLava = (x: number, z: number) =>
    (!!lake && Math.hypot(wrapDelta(x, lake.x, size), wrapDelta(z, lake.z, size)) <= lake.radius)
    || pools.some(p => Math.hypot(wrapDelta(x, p.x, size), wrapDelta(z, p.z, size)) <= p.radius)

  // 1. Old ash: fall from the volcano and its cones, carried downwind.
  const L = data.layout
  const wl = Math.hypot(L.windX, L.windZ) || 1
  const wx = L.windX / wl, wz = L.windZ / wl
  const falls = [{ x: L.volcano.x, z: L.volcano.z, reach: Math.max(260, L.volcano.radius * 1.6), weight: 1 }]
  for (const c of L.cones) falls.push({ x: c.x, z: c.z, reach: Math.max(120, c.radius * 1.3), weight: 0.55 })
  // Breakup from seeded whole-number harmonics over the tile, so it wraps exactly.
  const ph = rng(subSeed(data.seed, 685))
  const p1 = ph() * 6.283, p2 = ph() * 6.283, p3 = ph() * 6.283
  const k1 = 5 + Math.floor(ph() * 4), k2 = 7 + Math.floor(ph() * 5)
  const tau = (2 * Math.PI) / size
  for (let j = 0; j < n; j++) {
    const z = xs(j)
    for (let i = 0; i < n; i++) {
      const x = xs(i)
      let a = 0
      for (const f of falls) {
        const dx = wrapDelta(x, f.x, size), dz = wrapDelta(z, f.z, size)
        // Downwind the plume reaches twice as far; upwind half as far.
        const along = dx * wx + dz * wz, across = -dx * wz + dz * wx
        const stretch = along > 0 ? 2 : 0.5
        const d = Math.hypot(along / stretch, across)
        a += f.weight * Math.exp(-d / f.reach)
      }
      // Ash slides off steep ground and gathers in hollows.
      const k = j * n + i
      const gx = (h(i + 1, j) - h(i - 1, j)) / (2 * cell), gz = (h(i, j + 1) - h(i, j - 1)) / (2 * cell)
      const slope = Math.hypot(gx, gz)
      const ring = (h(i + 2, j) + h(i - 2, j) + h(i, j + 2) + h(i, j - 2)) * 0.25
      const hollow = clamp01((ring - hg[k]) / 6)
      const breakup = 0.8 + 0.1 * Math.sin(k1 * x * tau + p1 + Math.sin(k2 * z * tau + p2)) + 0.1 * Math.sin(k2 * z * tau - k1 * x * tau + p3)
      ash[k] = clamp01(a * (1 - smooth(0.35, 0.85, slope)) * (0.75 + 0.5 * hollow) * breakup)
    }
  }

  // 2 and 3. Select a few hot vents, apart from one another.
  const next = rng(subSeed(data.seed, 686))
  const candidates = data.vents
    .map((v, index) => ({ v, index, score: (v.kind === 'flame' ? 2 : v.kind === 'embers' ? 1.5 : 0.5) + next() }))
    // Hot vents not standing in the lake or a pool (one there would hide its apron under lava). A
    // flame at a river's head is eligible: the channel covers only itself, and the apron shows around it.
    .filter(c => c.v.kind !== 'smoke' && !inStandingLava(c.v.x, c.v.z))
    .sort((a, b) => b.score - a.score)
  const chosen: typeof candidates = []
  for (const c of candidates) {
    if (chosen.length >= MAX_SELECTED) break
    if (chosen.some(o => Math.hypot(wrapDelta(c.v.x, o.v.x, size), wrapDelta(c.v.z, o.v.z, size)) < VENT_SPACING)) continue
    chosen.push(c)
  }

  const stampDisc = (x: number, z: number, r: number, visit: (k: number, d: number) => void) => {
    const ci = Math.round((x + half) / cell - 0.5), cj = Math.round((z + half) / cell - 0.5)
    const k = Math.ceil(r / cell) + 1
    for (let dj = -k; dj <= k; dj++) for (let di = -k; di <= k; di++) {
      const i = wrapIdx(ci + di), j = wrapIdx(cj + dj)
      const d = Math.hypot(wrapDelta(xs(i), x, size), wrapDelta(xs(j), z, size))
      if (d <= r) visit(j * n + i, d)
    }
  }

  // Trace each source separately. Two flows can share a channel all the
  // way to the sea even when their vents are far apart. Only the stronger
  // deposit supplies the packed texture at a shared texel.
  const footprint = new Set<number>()
  for (const { v, index } of chosen) {
    const y0 = sampler.heightAt(v.x, v.z)
    // Glass apron, pushed downhill: the far side of the vent's fall line reaches further.
    const r = 14 + 4 * v.size
    const e = 6
    const gx = sampler.heightAt(v.x + e, v.z) - sampler.heightAt(v.x - e, v.z)
    const gz = sampler.heightAt(v.x, v.z + e) - sampler.heightAt(v.x, v.z - e)
    const gl = Math.hypot(gx, gz) || 1
    const dhx = -gx / gl, dhz = -gz / gl
    stampDisc(v.x, v.z, r * 1.8, (k, d) => {
      const i = k % n, j = (k / n) | 0
      const dx = wrapDelta(xs(i), v.x, size), dz = wrapDelta(xs(j), v.z, size)
      const down = d > 0 ? (dx * dhx + dz * dhz) / d : 0
      const reach = r * (1 + 0.8 * Math.max(0, down))
      const g = 1 - smooth(0.6 * reach, reach, d)
      if (g > glass[k]) { glass[k] = g; if (basalt[k] < 0.01) phase[k] = clamp01(d / reach) }
    })

    // Young basalt: steepest descent on the history grid from the vent.
    let ci = wrapIdx(Math.round((v.x + half) / cell - 0.5)), cj = wrapIdx(Math.round((v.z + half) / cell - 0.5))
    const path: [number, number, number][] = [[xs(ci), xs(cj), h(ci, cj)]]
    let length = 0, end: FireHistorySource['end'] = 'length'
    while (length < FLOW_MAX) {
      let bi = ci, bj = cj, bh = h(ci, cj)
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const hh = h(ci + di, cj + dj)
        // Per metre of travel, so diagonals compete fairly.
        if ((hh - h(ci, cj)) / Math.hypot(di, dj) < (bh - h(ci, cj)) / Math.max(1, Math.hypot(bi - ci, bj - cj))) { bi = ci + di; bj = cj + dj; bh = hh }
      }
      if (bi === ci && bj === cj) { end = 'basin'; break }
      length += cell * Math.hypot(bi - ci, bj - cj)
      ci = wrapIdx(bi); cj = wrapIdx(bj)
      path.push([xs(ci), xs(cj), h(ci, cj)])
      if (h(ci, cj) <= 0) { end = 'sea'; break }
    }
    footprint.clear()
    for (let s = 0; s < path.length; s++) {
      const [px, pz] = path[s]
      const t = path.length > 1 ? s / (path.length - 1) : 0
      const w = (6 + 1.2 * v.size) * (0.7 + 0.9 * t)
      stampDisc(px, pz, w, (k, d) => {
        const b = (1 - smooth(0.55 * w, w, d)) * (1 - 0.25 * t)
        if (b > 0) footprint.add(k)
        if (b > basalt[k]) { basalt[k] = b; phase[k] = t }
      })
    }
    const last = path[path.length - 1]
    const trace = new Float32Array(path.length * 3)
    path.forEach(([px, pz, py], s) => { trace[s * 3] = px; trace[s * 3 + 1] = py; trace[s * 3 + 2] = pz })
    sources.push({ kind: 'vent', index, x: v.x, z: v.z, y: y0, startY: path[0][2], length, endY: last[2], end, texels: footprint.size, path: trace })
  }

  // Older levees along the existing lava rivers: earlier flows used the same channels.
  rivers.forEach((river, index) => {
    footprint.clear()
    let length = 0
    const pts = river.points
    for (let s = 0; s < pts.length; s++) {
      if (s > 0) length += Math.hypot(pts[s].x - pts[s - 1].x, pts[s].z - pts[s - 1].z)
      const t = pts.length > 1 ? s / (pts.length - 1) : 0
      const inner = river.width * 0.5, outer = inner + 6 + river.width * 0.8
      stampDisc(pts[s].x, pts[s].z, outer, (k, d) => {
        if (d < inner) return
        const b = 0.6 * (1 - smooth(inner + 0.5 * (outer - inner), outer, d))
        if (b > 0) footprint.add(k)
        if (b > basalt[k]) { basalt[k] = b; phase[k] = 0.5 + 0.5 * t }
      })
    }
    const p0 = pts[0], pe = pts[pts.length - 1]
    if (p0) sources.push({ kind: 'river', index, x: p0.x, z: p0.z, y: p0.y, length, endY: pe.y, texels: footprint.size })
  })

  // Lay the deposits in order and pack them.
  const out = new Uint8Array(texels * 4)
  for (let k = 0; k < texels; k++) {
    if (covered[k] || hg[k] < 0) continue
    const b = basalt[k]
    const g = glass[k] * (1 - b)
    const a = ash[k] * (1 - b) * (1 - g)
    out[k * 4] = Math.round(a * 255)
    out[k * 4 + 1] = Math.round(g * 255)
    out[k * 4 + 2] = Math.round(b * 255)
    out[k * 4 + 3] = Math.round(clamp01(phase[k]) * 255)
  }
  return { n, cell, size, texels: out, sources }
}

/**
 * As a generation pass, for tools and tests: after every pass that moves the ground. The game does
 * not run it at generation; ProceduralTerrain builds the history on demand while the trial is on.
 */
export const fireHistoryPass: TerrainPass = {
  name: 'fireHistory',
  run(data) {
    data.fireHistory = buildFireHistory(data)
  },
}
