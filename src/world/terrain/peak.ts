/**
 * Peak pass (issue 309): the sculpted summit of a live volcano and the couloirs its lava leaves by.
 *
 * The summit as shipped is a level table with a shallow round crater, and its lava runs down
 * radial spokes that the gaps in the spiral road happen to leave, which from the air is a cross.
 * With `terrain.peakStyle` on (shared/previewParams.ts) this pass replaces both, on worlds whose
 * centre is a live volcano (Volcanic and Obsidian):
 *
 *  - a deep crater, off centre, with an uneven outline and inner walls that step down in tilted
 *    benches to a small lava lake;
 *  - a breach: a canyon through the rim on one side, where the lake overflows;
 *  - a crown of rim peaks standing outside the rim road, tall at the back and low toward the
 *    breach. On Obsidian they are glass shards: prisms with planar faces and softly bevelled
 *    edges, wide enough for the 4 m grid to draw as planes. On Volcanic they are eroded fangs;
 *  - couloirs: leveed channels that wind down the flank from the breach and from vents to one
 *    side of it. The lava pass lays its rivers in them (lava.ts planRivers), so the drainage is
 *    one dominant cascade and a cluster of breakouts on one side, never spokes.
 *
 * It runs after the roads pass and fades to nothing beside every road (`roadDist`), so the rim
 * road, the climb and their shoulders are exactly as the roads pass left them, and a rim peak
 * opens into a gate wherever a road comes through.
 *
 * Three styles share the code: 1 breached crown, 2 twin-spire rift, 3 stepped amphitheatre.
 * Integer and IEEE arithmetic only (see noise.ts): no Math.sin, Math.atan2 or Math.pow.
 */
import { SPAWN_BLEND_RADIUS, type TerrainData, type TerrainPass, rimRadius, volcanoT } from './generate'
import { ROAD_CLEARANCE } from './lava'
import { perlin, ridged, rng, smoothstep, subSeed } from './noise'
import { type P2, distanceToPolyline, normalize2, sq, steer, visitNearPolyline } from './raster'
import { ROAD_FLAT_HALF } from './roadConstants'
import { HeightSampler } from './sampler'
import { KIND_VOLCANIC, type TerrainSettings } from './settings'

/** A channel down the mountain that the lava pass lays one river in. */
export interface PeakCouloir {
  pts: P2[]
  /** Unit direction from the summit to its source. */
  dirX: number
  dirZ: number
  /** True for the one that leaves the crater lake through the breach. */
  overflow: boolean
  /** Radius of the pool at its foot: small where it stops above a road, wide where it runs out. */
  pool: number
  /** Half the channel's width: the cascade from the breach is the widest. */
  half: number
}

export interface PeakPlan {
  style: number
  /** Unit direction of the breach, from the summit outward. */
  breachX: number
  breachZ: number
  /** Radius of the crater's level floor, where the lake's lava shows, metres. */
  floorRadius: number
  couloirs: PeakCouloir[]
}

/** The look whose rim peaks are glass shards (palettes.ts: Obsidian). */
const LOOK_OBSIDIAN = 5

/** One rim peak: where it stands round the rim, in 7.5 degree steps from the breach, and its size. */
type FinSpec = readonly [angle: number, height: number, length: number]
/** One breakout: its direction in 7.5 degree steps from the breach, and how far down the flank it starts (volcanoT). */
type FlowSpec = readonly [angle: number, start: number]

interface Style {
  /** Crater depth from the rim road's bench to the floor, metres at the standard caldera size. */
  depth: number
  /** Benches down the inner wall. Each needs some 14 m of wall to read on a 4 m grid. */
  steps: number
  /** Where the crater's floor begins, as a share of its radius: smaller is a longer wall and a smaller lake. */
  floor: number
  /** The tallest rim peak above the bench on Obsidian, metres. Rock peaks are lower (ROCK_RELIEF). */
  crown: number
  /** Half width of a shard's roof, metres: narrow reads as a blade, wide as a column. */
  roof: number
  fins: readonly FinSpec[]
  flows: readonly FlowSpec[]
  /** Half width of the breach canyon's floor, metres. */
  breach: number
  /** A straight rift across the rim at this angle (7.5 degree steps), or null. */
  rift: number | null
  /** 0..1: how strongly the flank outside the rim is cut into stepped ledges. */
  ledges: number
}

const STYLES: readonly (Style | null)[] = [
  null,
  // 1 Breached crown: a horseshoe of shards, tallest at the back, opening to one deep breach.
  {
    depth: 40, steps: 2, floor: 0.46, crown: 122, roof: 6, breach: 11, rift: null, ledges: 0,
    fins: [[4, 0.46, 56], [7, 0.36, 44], [10, 0.66, 74], [13, 0.5, 60], [16, 0.72, 70], [19, 1, 104], [22, 0.56, 64], [-23, 0.74, 84], [-5, 0.42, 52], [-8, 0.6, 66], [-11, 0.44, 50], [-14, 0.86, 92], [-17, 0.52, 58], [-20, 0.64, 76]],
    flows: [[7, 0.43], [15, 0.6]],
  },
  // 2 Twin-spire rift: two great unequal spires either side of a rift, and a low broken rim.
  {
    depth: 46, steps: 2, floor: 0.5, crown: 168, roof: 6, breach: 10, rift: 16, ledges: 0,
    fins: [[13, 1, 82], [19, 0.72, 66], [5, 0.26, 44], [9, 0.2, 38], [23, 0.24, 40], [-5, 0.24, 40], [-8, 0.18, 36], [-11, 0.3, 50], [-14, 0.2, 38], [-17, 0.28, 46], [-21, 0.34, 54]],
    flows: [[15, 0.44], [18, 0.66]],
  },
  // 3 Stepped amphitheatre: a low ring of stout columns over a wide stepped crater and cascade.
  {
    depth: 34, steps: 3, floor: 0.3, crown: 64, roof: 9, breach: 17, rift: null, ledges: 1,
    fins: [[4, 0.7, 40], [7, 0.5, 36], [10, 0.95, 48], [14, 0.6, 40], [17, 1, 52], [21, 0.75, 44], [-4, 0.55, 36], [-8, 0.85, 46], [-12, 0.5, 38], [-16, 0.9, 50], [-20, 0.65, 42]],
    flows: [[-12, 0.55]],
  },
]

/** Rock rim peaks stand this share of a shard's height: eroded stone does not hold a blade's edge. */
const ROCK_RELIEF = 0.85
/** The caldera size the style metres are given for. */
const STANDARD_CALDERA = 62

function styleOf(s: TerrainSettings): Style | null {
  if (s.kind !== KIND_VOLCANIC || s.dry > 0) return null
  return STYLES[Math.round(s.peakStyle)] ?? null
}

/** True when this world's summit is sculpted by this pass. */
export function peakActive(s: TerrainSettings): boolean {
  return s.peakStyle > 0 && styleOf(s) !== null
}

/** Depth of the sculpted crater below the rim road's bench, for a caldera of radius `rc`. */
export function peakDepth(s: TerrainSettings, rc: number): number {
  const st = styleOf(s)
  return st ? st.depth * (rc / STANDARD_CALDERA) : 0
}

// cos and sin of 7.5 degrees.
const C75 = 0.9914448613738104
const S75 = 0.13052619222005157

/** Unit vector (x, z) turned by `steps` times 7.5 degrees, `side` (1 or -1) choosing the hand. */
function turned(x: number, z: number, steps: number, side: number): [number, number] {
  const s = (steps < 0 ? -S75 : S75) * side
  for (let i = steps < 0 ? -steps : steps; i > 0; i--) {
    const nx = x * C75 - z * s
    z = x * s + z * C75
    x = nx
  }
  return normalize2(x, z)
}

/** The smaller of two heights, with the crease between them rounded over `k` metres. */
function smin(a: number, b: number, k: number): number {
  const h = k - (a > b ? a - b : b - a)
  const m = a < b ? a : b
  return h <= 0 ? m : m - (h * h) / (4 * k)
}

/** 0..1 stepped into `steps` benches: a nearly level tread, then a steep riser. */
function benches(w: number, steps: number): number {
  const f = w * steps
  const i = Math.floor(f)
  const t = f - i
  return (i + 0.06 * t + 0.94 * smoothstep(0.56, 1, t)) / steps
}

interface Fin {
  /** Foot of the inner face. */
  x: number
  z: number
  /** Unit axis, outward along the ridge. */
  dx: number
  dz: number
  /** Ridge height at the inner end, absolute. */
  top: number
  /** Ridge slope along the axis: negative falls away down the flank, positive rears up outward. */
  rise: number
  length: number
  /** Slopes of the inner face, the two sides and the prow. */
  inner: number
  left: number
  right: number
  prow: number
  roof: number
  /** Slope of the roof across the ridge, so the tip is a chisel and not a tent. */
  tilt: number
  seed: number
}

/** Height of one rim peak at (x, z), absolute; far below the ground away from it. */
function finHeight(f: Fin, x: number, z: number, crystal: boolean, bench: number): number {
  const px = x - f.x
  const pz = z - f.z
  let a = px * f.dx + pz * f.dz
  let l = pz * f.dx - px * f.dz
  if (!crystal) {
    // Stone: the ridge wanders and its faces are broken, so no plane survives.
    l += 7 * perlin(a * 0.03, 3.3, f.seed)
    a += 5 * perlin(l * 0.06, 7.1, f.seed + 1)
  }
  const ridge = f.top + f.rise * a + f.tilt * l
  let y = bench - 6 + f.inner * (a + 3)
  const k = crystal ? 4.5 : 6.5
  y = smin(y, ridge, k)
  y = smin(y, ridge + f.right * (f.roof - l), k)
  y = smin(y, ridge + f.left * (f.roof + l), k)
  y = smin(y, f.top + f.rise * f.length + f.prow * (f.length - a), k)
  if (!crystal) y += (f.top - bench) * 0.22 * (ridged(x * 0.03, z * 0.03, f.seed + 2, 2) - 0.45)
  return y
}

/** How much of the sculpting applies beside a road: none on its level strip, all of it past the shoulder. */
function offRoad(roadDist: number): number {
  return smoothstep(ROAD_FLAT_HALF + 1.5, ROAD_FLAT_HALF + 11, roadDist)
}

const STEP = 6
/**
 * Half the channel's width, metres: the cascade from the breach, and a breakout (lava.ts's own 6 m).
 * The cascade's is the widest that still clears a road's shoulder at ROAD_CLEARANCE.
 */
const CASCADE_HALF = 8
const BREAKOUT_HALF = 6
// Headings tried on the plain: straight on, and 25 and 50 degrees to either side (cos, sin).
const PLAIN_TURNS: readonly (readonly [number, number])[] = [
  [1, 0], [0.9063077870366499, 0.42261826174069944], [0.9063077870366499, -0.42261826174069944],
  [0.6427876096865394, 0.766044443118978], [0.6427876096865394, -0.766044443118978],
]
// cos and sin of 7 degrees: a 49 m curve at 6 m a step, tight enough for an S-bend on a flank.
const TURN_COULOIR: readonly [number, number] = [0.992546151641322, 0.12186934340514748]
/**
 * Shorter stretches between roads are not worth a river. Less than lava.ts asks of a spoke (72 m):
 * the climb wraps the cone closely, and a couloir is seen again below each wrap.
 */
const MIN_COULOIR = 60
/** Couloirs keep this far apart, as rivers do (lava.ts riverClear). */
const COULOIR_APART = 44

/**
 * Plan the couloirs on the ground as the roads pass left it: the overflow through the breach,
 * then each breakout, each walked down the fall line with a slow swing either side of it. A
 * couloir never crosses a road: it stops short, and a new one starts below, as lava that went
 * through a tube. Every stretch is one river.
 */
function planCouloirs(data: TerrainData, st: Style, bx: number, bz: number, side: number, breached: boolean): PeakCouloir[] {
  const L = data.layout
  const v = L.volcano
  const s = new HeightSampler(data)
  const half = data.size / 2
  const rho = rimRadius(v)
  const swingSeed = subSeed(data.seed, 311)
  const out: PeakCouloir[] = []

  const roadClear = (x: number, z: number) => {
    for (const r of data.roads) if (distanceToPolyline(r.points, r.closed, x, z) < ROAD_CLEARANCE) return false
    return L.spawns.every((p) => sq(x - p.x) + sq(z - p.z) > sq(SPAWN_BLEND_RADIUS + 30))
  }
  const apart = (x: number, z: number) => out.every((c) => distanceToPolyline(c.pts, false, x, z) > COULOIR_APART)

  /** Walk one chain down from the end of `pts`, pushing every stretch long enough to `out`. */
  const walk = (pts: P2[], hx: number, hz: number, dirX: number, dirZ: number, overflow: boolean, chain: number) => {
    let { x, z } = pts[pts.length - 1]
    let travelled = pts.length * STEP
    let lowest = s.heightAt(x, z)
    const close = (pool: number) => {
      if ((pts.length - 1) * STEP >= MIN_COULOIR) out.push({ pts, dirX, dirZ, overflow, pool, half: chain === 0 ? CASCADE_HALF : BREAKOUT_HALF })
    }
    for (let step = 0; step < 420; step++) {
      // The fall line of the mountain, not of the crag underfoot: sampled wide.
      const gx = (s.heightAt(x + 26, z) - s.heightAt(x - 26, z)) / 52
      const gz = (s.heightAt(x, z + 26) - s.heightAt(x, z - 26)) / 52
      const slope = Math.sqrt(gx * gx + gz * gz)
      let [fx, fz] = normalize2(-gx, -gz)
      if (slope < 0.06) {
        // Nearly level: keep on outward from the mountain instead of circling.
        const [ox, oz] = normalize2(x - v.x, z - v.z)
        const k = slope / 0.06
        ;[fx, fz] = normalize2(fx * k + ox * (1 - k), fz * k + oz * (1 - k))
      }
      // Swing either side of the fall line: wide on gentle ground, less where it is steep.
      let swing = 2.6 * perlin(travelled * 0.009, chain * 9.7 + 0.5, swingSeed)
      swing = (swing < -1 ? -1 : swing > 1 ? 1 : swing) * (slope > 1.2 ? 0.78 : 0.95)
      let [tx, tz] = normalize2(fx - fz * swing, fz + fx * swing)
      if (volcanoT(v, x, z) > 1) {
        // On the plain the fall line is faint and hills stand in the way: of five headings round
        // the swung one, take the lowest ground a little ahead that still leads away.
        let best = Infinity
        const sx = tx
        const sz = tz
        for (const [c, sn] of PLAIN_TURNS) {
          const cx = sx * c - sz * sn
          const cz = sx * sn + sz * c
          if (cx * (x - v.x) + cz * (z - v.z) < 0) continue
          const y = s.heightAt(x + cx * 30, z + cz * 30) + (c < 0.95 ? 0.6 : 0) + (c < 0.8 ? 0.6 : 0)
          if (y < best) { best = y; tx = cx; tz = cz }
        }
      }
      ;[hx, hz] = steer(hx, hz, tx, tz, TURN_COULOIR)
      const nx = x + hx * STEP
      const nz = z + hz * STEP
      if (half - Math.max(Math.abs(nx), Math.abs(nz)) < 200) break
      const ground = s.heightAt(nx, nz)
      if (ground < 2 || !apart(nx, nz)) break
      if (!roadClear(nx, nz)) {
        // Through a tube under the road: come out where the ground is clear again and lower.
        close(10)
        let found = false
        // (Far enough to pass under two wraps of the climb, or the last wrap and the foot road.)
        for (let j = 2; j <= 40 && !found; j++) {
          const qx = x + hx * STEP * j
          const qz = z + hz * STEP * j
          if (half - Math.max(Math.abs(qx), Math.abs(qz)) < 200) break
          if (!roadClear(qx, qz) || !apart(qx, qz)) continue
          const qy = s.heightAt(qx, qz)
          if (qy < 2 || qy > lowest + 1) break
          x = qx
          z = qz
          lowest = qy
          found = true
        }
        if (!found) return
        const [qdx, qdz] = normalize2(x - v.x, z - v.z)
        pts = [{ x, z }]
        dirX = qdx
        dirZ = qdz
        overflow = false
        travelled += STEP * 8
        continue
      }
      // A rise the channel can be cut through is fine: a crag on the flank, a roll of the plain.
      // A hill is the end of the flow.
      if (ground > lowest + (volcanoT(v, nx, nz) > 1 ? 5 : 16)) break
      if (ground < lowest) lowest = ground
      x = nx
      z = nz
      travelled += STEP
      pts.push({ x, z })
    }
    close(24)
  }

  if (breached) {
    // Straight through the rim, bowed a little toward one side: the gap the rim road leaves is narrow.
    const from = v.calderaRadius * 0.62
    const to = rho + 34
    const pts: P2[] = []
    let ok = true
    for (let r = from; r <= to && ok; r += STEP) {
      const u = (r - from) / (to - from)
      const bow = 6 * side * 16 * u * u * (1 - u) * (1 - u)
      const x = v.x + bx * r - bz * bow
      const z = v.z + bz * r + bx * bow
      if (!roadClear(x, z)) ok = false
      else pts.push({ x, z })
    }
    if (ok && pts.length > 2) walk(pts, bx, bz, bx, bz, true, 0)
  }
  st.flows.forEach(([angle, start], i) => {
    const [dx, dz] = turned(bx, bz, angle, side)
    let g = dx * v.gentleX + dz * v.gentleZ
    g = g > 0 ? g * g : 0
    const reach = v.radius * (1 + v.gentleStretch * g)
    // The vent: the first clear ground at or below the asked height on this bearing.
    for (let r = reach * start; r < reach * 0.92; r += STEP) {
      const x = v.x + dx * r
      const z = v.z + dz * r
      if (!roadClear(x, z) || !apart(x, z)) continue
      walk([{ x, z }], dx, dz, dx, dz, false, i + 1)
      break
    }
  })
  return out
}

export const peakPass: TerrainPass = {
  name: 'peak',
  run(data) {
    const L = data.layout
    L.peak = null
    const st = styleOf(data.settings)
    if (!st || !peakActive(data.settings)) return
    const v = L.volcano
    const rc = v.calderaRadius
    const rho = rimRadius(v)
    const k = rc / STANDARD_CALDERA
    const bench = L.summitHeight
    const floor = v.floorHeight
    const crystal = Math.round(data.settings.look) === LOOK_OBSIDIAN
    const next = rng(subSeed(data.seed, 309))
    const side = next() < 0.5 ? 1 : -1
    const seedA = subSeed(data.seed, 310)

    // The breach is where the roads pass opened the rim road for the lake's overflow. Without
    // one (no direction was clear of the climb) the low side still faces away from the climb.
    const breached = Boolean(L.spillway)
    const [bx, bz] = L.spillway ? [L.spillway.dirX, L.spillway.dirZ] : normalize2(-v.gentleX, -v.gentleZ)

    const couloirs = planCouloirs(data, st, bx, bz, side, breached)

    // --- Rim peaks ---------------------------------------------------------------------------
    const crown = st.crown * k * (crystal ? 1 : ROCK_RELIEF)
    const fins: Fin[] = st.fins.map(([angle, height, length], i) => {
      const [fx, fz] = turned(bx, bz, angle, side)
      // A few degrees off its bearing, and its axis twisted off the radius, so no two match.
      const [ux, uz] = normalize2(fx - fz * (next() - 0.5) * 0.2, fz + fx * (next() - 0.5) * 0.2)
      const twist = (next() - 0.5) * 0.9
      const [dx, dz] = normalize2(ux - uz * twist, uz + ux * twist)
      const h = crown * height * (0.86 + 0.28 * next())
      // As near the rim road as its shoulder allows: from the road they stand over the driver.
      const foot = rho + ROAD_FLAT_HALF + 5 + 8 * next()
      return {
        x: v.x + ux * foot, z: v.z + uz * foot, dx, dz,
        top: bench + h,
        // Most ridges fall away down the flank; on Obsidian some rear up outward, a crown flaring open.
        rise: crystal ? -0.55 + 0.85 * next() : -0.75 + 0.4 * next(),
        length: length * k * (0.9 + 0.25 * next()),
        inner: crystal ? 3.4 + 1.6 * next() : 2.4 + 1.1 * next(),
        left: crystal ? 3.2 + 2.6 * next() : 2.2 + 1.4 * next(),
        right: crystal ? 3.2 + 2.6 * next() : 2.2 + 1.4 * next(),
        prow: crystal ? 4 + 3 * next() : 2.6 + 1.4 * next(),
        roof: st.roof * k * (0.7 + 0.6 * next()),
        tilt: crystal ? (next() - 0.5) * 1.1 : 0,
        seed: subSeed(data.seed, 320 + i),
      }
    })

    // --- Crater ------------------------------------------------------------------------------
    // Off centre toward the breach, with one deep embayment where a wall has collapsed.
    const cx = v.x + bx * rc * 0.08
    const cz = v.z + bz * rc * 0.08
    const [ex, ez] = turned(bx, bz, st.rift ?? 14 + Math.floor(next() * 6), side)
    // The strata dip across the crater, so its benches are not level rings.
    const [tx, tz] = turned(bx, bz, 5 + Math.floor(next() * 10), -side)

    const n = data.resolution
    const cell = data.cell
    const half = data.size / 2
    const h = data.heights
    const reach = rho + 60 + 190 * k
    const ix0 = Math.max(0, Math.floor((v.x - reach + half) / cell))
    const ix1 = Math.min(n - 1, Math.ceil((v.x + reach + half) / cell))
    const iz0 = Math.max(0, Math.floor((v.z - reach + half) / cell))
    const iz1 = Math.min(n - 1, Math.ceil((v.z + reach + half) / cell))
    for (let iz = iz0; iz <= iz1; iz++) {
      const z = -half + iz * cell
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = -half + ix * cell
        const i = iz * n + ix
        const m = offRoad(data.roadDist[i])
        if (m <= 0) continue
        const base = h[i]
        let y = base

        const qx = x - cx
        const qz = z - cz
        const qr = Math.sqrt(qx * qx + qz * qz)
        if (qr < rc * 1.3) {
          const inv = qr > 1e-6 ? 1 / qr : 0
          const ux = qx * inv
          const uz = qz * inv
          const bay = ux * ex + uz * ez
          const outline = rc * (0.92 + 0.1 * perlin(ux * 1.9 + 7, uz * 1.9, seedA) + 0.15 * smoothstep(0.45, 1, bay))
          const q = qr / outline
          if (q < 1) {
            // 0 at the lip, 1 on the floor.
            const w = q <= st.floor ? 1 : (1 - q) / (1 - st.floor)
            const dip = (0.34 * (ux * tx + uz * tz) + 0.2 * perlin(ux * 3.1, uz * 3.1, seedA + 1)) * smoothstep(0, 0.22, w) * smoothstep(1, 0.8, w)
            let ws = benches(w + dip / st.steps, st.steps)
            ws = ws < 0 ? 0 : ws > 1 ? 1 : ws
            const wall = bench + (floor - bench) * ws
            if (wall < y) y = wall
          }
        }

        for (const f of fins) {
          const fy = finHeight(f, x, z, crystal, bench)
          if (fy > y) y = fy
        }

        if (st.ledges > 0) {
          // Stepped ledges on the flank just outside the rim: the cone's own slope, cut into treads.
          const dx = x - v.x
          const dz = z - v.z
          const r = Math.sqrt(dx * dx + dz * dz)
          const band = smoothstep(rho + 26, rho + 52, r) * smoothstep(rho + 60 + 150 * k, rho + 60 + 80 * k, r)
          if (band > 0 && y < bench) {
            const tread = 17 * k
            const lift = 0.5 * tread * perlin(x * 0.006, z * 0.006, seedA + 2)
            const d = (bench - y + lift) / tread
            const stepped = bench + lift - tread * benches(d - Math.floor(d), 1) - tread * Math.floor(d)
            y += (stepped - y) * band * st.ledges * (0.45 + 0.55 * smoothstep(-0.2, 0.3, perlin(x * 0.004 + 9, z * 0.004, seedA + 3)))
          }
        }

        h[i] = base + (y - base) * m
      }
    }

    // --- Couloirs and the rift -----------------------------------------------------------------
    // Nearest centreline and its floor for every sample near one, then one cut and its levees.
    const lake = floor + 1.5
    const near = new Float32Array(n * n).fill(1e9)
    const bed = new Float32Array(n * n)
    const deep = new Uint8Array(n * n)
    const wide = new Float32Array(n * n)
    const s = new HeightSampler(data)
    const channels: { pts: P2[]; overflow: boolean; depth: number; half: number }[] = couloirs.map((c) => ({ pts: c.pts, overflow: c.overflow, depth: 9 * k, half: c.half }))
    if (st.rift !== null) {
      // A straight rift from the crater out between the twin spires and on down the flank.
      const [rx, rz] = turned(bx, bz, st.rift, side)
      const pts: P2[] = []
      for (let r = rc * 0.7; r < v.radius * 0.7; r += STEP) {
        const wob = 5 * perlin(r * 0.02, 1.7, seedA + 4)
        pts.push({ x: v.x + rx * r - rz * wob, z: v.z + rz * r + rx * wob })
      }
      channels.push({ pts, overflow: false, depth: 15 * k, half: 5 })
    }
    for (const c of channels) {
      let level = Infinity
      const floors = c.pts.map((p) => {
        const r = Math.sqrt(sq(p.x - v.x) + sq(p.z - v.z))
        // Through the rim the overflow's floor is the lake's own level; below it follows the ground down.
        const want = c.overflow && r < rho + 30 ? lake + 0.4 : s.heightAt(p.x, p.z) - c.depth * (volcanoT(v, p.x, p.z) > 1 ? 0.45 : 1)
        level = Math.min(want, level - 0.02)
        return level
      })
      visitNearPolyline(data, c.pts, false, 46 * k, (i, d, seg, t) => {
        if (d >= near[i]) return
        near[i] = d
        bed[i] = floors[seg] + (floors[seg + 1] - floors[seg]) * t
        deep[i] = c.overflow ? 1 : 0
        wide[i] = c.half
      })
    }
    for (let i = 0; i < near.length; i++) {
      const d = near[i]
      if (d > 1e8) continue
      const m = offRoad(data.roadDist[i])
      if (m <= 0) continue
      const x = -half + (i % n) * cell
      const z = -half + Math.floor(i / n) * cell
      const r = Math.sqrt(sq(x - v.x) + sq(z - v.z))
      // The breach is a canyon through the rim; a couloir on the flank is narrower and shallower walled.
      const inRim = deep[i] === 1 && r < rho + 40
      const flat = (inRim ? st.breach + wide[i] - BREAKOUT_HALF : wide[i] + 2.5) * k * (1 + 0.22 * perlin(x * 0.03, z * 0.03, seedA + 5))
      const e = d - flat
      const base = h[i]
      let y = base
      if (e <= 0) {
        // The floor: cut down to it, and filled up to it where the ground dips under the channel.
        if (inRim) { if (bed[i] < y) y = bed[i] } else y = bed[i]
      } else {
        const wall = bed[i] + (inRim ? 1.5 + 0.5 * perlin(x * 0.02, z * 0.02, seedA + 6) : 0.95) * e
        if (wall < y) y = wall
        else if (!inRim && e < 12) {
          // A levee, as flowing lava builds: the low side of a channel crossing a slope is banked up.
          const bank = bed[i] + 4.2 * smoothstep(0, 5, e)
          if (bank > y) y += (bank - y) * smoothstep(12, 6, e)
        }
      }
      h[i] = base + (y - base) * m
    }

    L.peak = { style: Math.round(data.settings.peakStyle), breachX: bx, breachZ: bz, floorRadius: rc * 0.82 * st.floor, couloirs }
  },
}
