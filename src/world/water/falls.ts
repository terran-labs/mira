import * as THREE from 'three/webgpu'
import { Fn, If, abs, float, materialColor, max, mix, mx_noise_float, positionView, smoothstep, time, uv, vec2, vec3 } from 'three/tsl'
import { DROP_FALL, RIVER_DRAPE_DEPTH, findDrops, riverSpeed, type LavaFeatures, type RiverDrop } from '../terrain/lava'
import { distanceToPolyline } from '../terrain/raster'
import { KIND_VOLCANIC } from '../terrain/settings'

type Point = { x: number; y: number; z: number }
type Ground = { heightAt(x: number, z: number): number }

export { RIVER_DRAPE_DEPTH }

/**
 * Where a water river is, drawn and floated on alike (drapedRivers; physics reads it through
 * ProceduralTerrain.waterRivers). The planned surface (`points[].y`) never rises, but the ground under it can fall away faster: a mouth pool carved into a
 * bowl, or a cliff the channel carve could not follow on the 4 m grid. Drawn at the planned
 * height there, the ribbon is a level slab hanging in the air. Unsupported water falls, so
 * each point is lowered to sit no more than RIVER_DRAPE_DEPTH above the ground under it, or
 * on the receiving water (`waterAt`: lake, pool or sea surface, -Infinity where there is
 * none), whichever is higher. The tail that lies on the receiving water is cut one point in,
 * so the ribbon meets that surface instead of lying flat on it.
 *
 * `floor` is the surface of the pool the river feeds, for a seated river (previewParams.ts
 * riverSeating): it never runs lower than that. The bed at a mouth is carved well below the pool
 * and beyond its disc (lava.ts mouthDepth), and a river laid on that bed dived under the pool's
 * own level and stepped back up onto it: the pool backs up into its mouth instead.
 *
 * `standAt`, also for a seated river, is still liquid the river lies on without ending in it:
 * the summit lake a river runs out of. Its head was laid on the lake's bed plus a river's depth,
 * under the lake's surface; it lies at the lake's level until it leaves the lake.
 */
export function drapeRiver(
  ground: Ground, points: readonly Point[], waterAt: (x: number, z: number) => number, floor = -Infinity,
  standAt: (x: number, z: number) => number = waterAt,
): Point[] {
  // On the ribbon's own 3 m spacing, so no vertex the ribbon adds lies between drape samples.
  const dense: Point[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1]
    const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / DRAPE_STEP))
    for (let k = 0; k < n; k++) dense.push(lerp(a, b, k / n))
  }
  dense.push(points[points.length - 1])
  const out: Point[] = []
  const held = (p: Point, y: number) => {
    const bed = ground.heightAt(p.x, p.z)
    return Math.max(bed + 0.15, Math.min(y, Math.max(bed + RIVER_DRAPE_DEPTH, standAt(p.x, p.z), floor)))
  }
  for (const p of dense) {
    const y = held(p, p.y)
    const prev = out[out.length - 1]
    const upstream = out[out.length - 2]
    const enteredFromLevelWater = !upstream || !prev || prev.y >= upstream.y - 0.25
    if (prev && enteredFromLevelWater && prev.y - y > RIVER_DRAPE_DEPTH) {
      // Support ends somewhere in this step: carry the water level to that edge, the lip.
      let lo = 0, hi = 1
      for (let k = 0; k < 8; k++) {
        const t = (lo + hi) / 2
        if (held(lerp(prev, p, t), prev.y) >= prev.y - .05) lo = t; else hi = t
      }
      if (lo > .02) out.push({ ...lerp(prev, p, lo), y: prev.y })
    }
    out.push({ x: p.x, y, z: p.z })
    // Once the river reaches still water it has arrived: stop one point inside.
    const receiving = waterAt(p.x, p.z)
    if (out.length > 1 && y <= receiving + .05) {
      out[out.length - 1].y = receiving
      break
    }
  }
  return out
}

const DRAPE_STEP = 1.25

/** The water a river's mouth runs into: the lake, a pool or the sea, -Infinity where there is none. */
export function receivingWater(lava: LavaFeatures, sea: number): (x: number, z: number) => number {
  const bodies = lava.lake ? [lava.lake, ...lava.pools] : lava.pools
  return (x, z) => {
    let y = sea
    for (const b of bodies) if ((x - b.x) ** 2 + (z - b.z) ** 2 < b.radius ** 2) y = Math.max(y, b.surface)
    return y
  }
}

/** Per world, the drapes for the last few sea levels: physics reads the live, gliding level and
 * grass the target one, and one slot would make them push each other out on every call. */
const draped = new WeakMap<LavaFeatures, { sea: number; ground: Ground; seated: boolean; rivers: readonly (readonly Point[])[] }[]>()
const DRAPES_KEPT = 4

/**
 * Every river's draped centre line (`drapeRiver`), in `lava.rivers` order: the surface water
 * rivers are drawn at and float things at. A pure function of the world (its rivers, its ground)
 * and the sea level, so every client computes the same line. Memoised per world and sea level;
 * the sea gliding to a new level recomputes it, a few milliseconds. `seated` (previewParams.ts
 * riverSeating) holds each river at or above the pool it feeds (drapeRiver `floor`).
 */
export function drapedRivers(lava: LavaFeatures, ground: Ground, sea: number, seated = false): readonly (readonly Point[])[] {
  let kept = draped.get(lava)
  if (!kept) draped.set(lava, (kept = []))
  const known = kept.find((k) => k.sea === sea && k.ground === ground && k.seated === seated)
  if (known) return known.rivers
  const waterAt = receivingWater(lava, sea)
  const poolAndSea = receivingWater({ lake: null, rivers: lava.rivers, pools: lava.pools }, sea)
  const rivers = lava.rivers.map((r) => {
    if (r.points.length < 2) return []
    const arriveAt = r.overflow ? poolAndSea : waterAt
    return seated ? drapeRiver(ground, r.points, arriveAt, r.pool.surface, waterAt) : drapeRiver(ground, r.points, arriveAt)
  })
  kept.unshift({ sea, ground, seated, rivers })
  kept.length = Math.min(kept.length, DRAPES_KEPT)
  return rivers
}

/**
 * The river lines liquid is drawn and floated at, for anything that asks where a world's liquid
 * is (physics, the minimap's colours, where grass grows): the draped lines for water rivers, and
 * for lava rivers too once rivers are seated (previewParams.ts riverSeating); else undefined,
 * meaning each river's planned line, which is where unseated lava rivers are drawn.
 */
export function waterRiverLines(data: { lava: LavaFeatures; settings: { kind: number; dry: number; riverSeating?: number } }, ground: Ground, sea: number): readonly (readonly Point[])[] | undefined {
  if (data.settings.kind === KIND_VOLCANIC && !data.settings.riverSeating) return undefined
  return drapedRivers(data.lava, ground, data.settings.dry ? -Infinity : sea, !!data.settings.riverSeating)
}

/**
 * The still liquid a seated river may stand on at (x, z), for the cap on its depth across its
 * width (surface.ts buildRiverSurface `seat`, lava.ts lavaSurfaceAt `seatGround`): the lake, pool
 * or sea there, and everywhere the pool this river feeds, which backs up into its mouth.
 */
export function seatLevel(river: { pool: { surface: number } }, stillAt: (x: number, z: number) => number): (x: number, z: number) => number {
  return (x, z) => Math.max(stillAt(x, z), river.pool.surface)
}

/**
 * Whether a river runs through (x, z), a little wider than its ribbon: where a lake's or pool's
 * rim is a river's mouth or outlet, not a lip (surface.ts buildStillSurface `lip`).
 */
export function riverCrossing(lava: LavaFeatures): (x: number, z: number) => boolean {
  return (x, z) => lava.rivers.some((r) => {
    const reach = r.width / 2 + 3, b = r.bounds
    if (r.points.length < 2 || x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach) return false
    return distanceToPolyline(r.points, false, x, z) < reach
  })
}

/** A river point as it is drawn: `blend` and `fade` are the ribbon's confluence weights. */
export interface ConfluencePoint extends Point {
  /** 0 where the river runs free, 1 where it lies in the still liquid it meets. */
  blend: number
  /** 1 everywhere but an end laid on still liquid, where the ribbon thins to 0. */
  fade: number
}

/** Metres of river over which it takes on the look of the still liquid it meets, or leaves. */
export const CONFLUENCE_RUN = 16
/** Metres a water ribbon reaches out over the still water it enters, thinning to nothing. */
export const CONFLUENCE_REACH = 9
/** A river point this close above a still surface that covers it lies in that liquid, metres. */
const IN_STILL = 0.3

/**
 * A draped river line with its confluence weights (issue 289): where a river runs into a lake,
 * a pool or the sea, and where one runs out of the summit lake, the ribbon is given the still
 * surface's look over CONFLUENCE_RUN, so no line shows where the two are drawn (the materials
 * cross-fade on `blend`: fx/material.ts createLavaMaterial, surface.ts createWaterSurface).
 *
 * `stillAt` is the still liquid's level at a point (receivingWater, the lake included). `blend`
 * is 1 on the points that lie in still liquid at either end and eases to 0 over the run beside
 * them. `reach` is for water, which is drawn translucent over the lake it lies on: it gives the
 * level of the lake or pool at a point (not the sea, -Infinity elsewhere). A mouth in one is
 * carried on over it for up to CONFLUENCE_REACH at its level and `fade` thins the ribbon to
 * nothing there, and over the stretch inside the lake at the head: the ribbon has no end to see.
 * Opaque lava needs none: at `blend` 1 it is the pool's own colour. A mouth in the open sea is
 * not carried on: the sea is drawn with its own waves, which a ribbon lying on it would cover.
 *
 * The added points lie on still liquid at its level, so nothing floats differently for them.
 */
export function confluenceLine(points: readonly Point[], stillAt: (x: number, z: number) => number, reach?: (x: number, z: number) => number): ConfluencePoint[] {
  const n = points.length
  if (n < 2) return points.map((p) => ({ ...p, blend: 0, fade: 1 }))
  const along = [0]
  for (let i = 1; i < n; i++) along.push(along[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].z - points[i - 1].z))
  const ease = (t: number) => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c) }
  const inStill = (p: Point) => p.y <= stillAt(p.x, p.z) + IN_STILL
  // The head: the leading points that lie in still liquid (a river out of the summit lake).
  let head = 0
  while (head < n - 1 && inStill(points[head])) head++
  const headEnd = head > 0 ? along[head - 1] : -Infinity
  // The mouth: a drape ends on the liquid it reaches (drapeRiver), so its last point is in it.
  const last = points[n - 1], level = stillAt(last.x, last.z)
  const arrived = inStill(last)
  const out: ConfluencePoint[] = points.map((p, i) => {
    const fromHead = head > 0 ? 1 - ease((along[i] - headEnd) / CONFLUENCE_RUN) : 0
    const fromMouth = arrived ? 1 - ease((along[n - 1] - along[i]) / CONFLUENCE_RUN) : 0
    // Thin in from the start across the stretch that lies in the lake.
    const fade = reach && headEnd > 1 ? ease(along[i] / Math.min(headEnd, CONFLUENCE_REACH)) : 1
    return { x: p.x, y: p.y, z: p.z, blend: Math.max(fromHead, fromMouth), fade }
  })
  if (reach && arrived && Number.isFinite(level) && reach(last.x, last.z) >= level - 0.01) {
    // On over the still water, as far as it is still that water, thinning to nothing.
    let dx = 0, dz = 0
    for (let i = n - 2; i >= 0 && dx === 0 && dz === 0; i--) {
      const l = Math.hypot(last.x - points[i].x, last.z - points[i].z)
      if (l > 1e-6) { dx = (last.x - points[i].x) / l; dz = (last.z - points[i].z) / l }
    }
    const added: Point[] = []
    for (let d = REACH_STEP; d <= CONFLUENCE_REACH + 1e-6 && (dx !== 0 || dz !== 0); d += REACH_STEP) {
      const x = last.x + dx * d, z = last.z + dz * d
      if (reach(x, z) < level - 0.01) break
      added.push({ x, y: level, z })
    }
    const total = added.length * REACH_STEP
    added.forEach((p, i) => out.push({ ...p, blend: 1, fade: 1 - ease(((i + 1) * REACH_STEP) / total) }))
  }
  return out
}

const REACH_STEP = 1.5

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }
}

export interface RiverPieces {
  /** The draped centre line for the ribbon. */
  points: Point[]
  /** Steep runs of the draped line, for the mist at their feet. */
  drops: RiverDrop[]
  /** Free-falling sheets, at most one per drop. */
  sheets: THREE.BufferGeometry[]
}

/**
 * Everything drawn for one river: the draped ribbon line, and for each steep run of it a
 * falling sheet. A long steep run may contain a short ledge without enough current to leap
 * the whole run, so the full arc is tried first, then its individual ledges, tallest first.
 */
export function riverPieces(
  ground: Ground, points: readonly Point[], width: number, waterAt: (x: number, z: number) => number,
  gravity: number, maxSpeed: number,
  /** The drape already made (drapedRivers), so drawing uses exactly what physics floats on. */
  ready?: readonly Point[],
): RiverPieces {
  const draped = ready ? [...ready] : drapeRiver(ground, points, waterAt)
  const drops = findDrops(draped)
  const sheets: THREE.BufferGeometry[] = []
  const covered: number[] = []
  // Sheer edges: one step falls further than a drop does over its whole run. The water
  // leaves the lip at the speed of the stretch above it and lands that far out.
  for (let i = 1; i + 1 < draped.length; i++) {
    const before = draped[i - 1], lip = draped[i], below = draped[i + 1]
    const drop = lip.y - below.y
    if (drop <= DROP_FALL || before.y - lip.y > RIVER_DRAPE_DEPTH) continue
    const run = Math.hypot(lip.x - before.x, lip.z - before.z)
    const along = Math.hypot(below.x - lip.x, below.z - lip.z) || 1
    const speed = riverSpeed(run > 0 ? Math.max(0, before.y - lip.y) / run : 0, maxSpeed)
    const throw_ = Math.max(.5, speed * Math.sqrt(2 * drop / gravity))
    const fx = lip.x + (below.x - lip.x) / along * throw_, fz = lip.z + (below.z - lip.z) / along * throw_
    // It lands on the receiving water where there is some, else at the level below the edge.
    const foot = { x: fx, y: Math.min(lip.y, Math.max(below.y, waterAt(fx, fz))), z: fz }
    const sheet = buildFallSheet(ground, lip, foot, width, gravity, maxSpeed)
    if (sheet) { sheets.push(sheet); covered.push(i) }
  }
  // Steep runs: the full arc first, then its individual ledges, tallest first.
  for (const drop of drops) {
    const s = drop.steepest
    if (covered.some((i) => i >= drop.start && i <= drop.end)) continue
    const ledges = Array.from({ length: s.end - s.start }, (_, i) => [s.start + i, s.start + i + 1] as const)
      .sort(([a, b], [c, d]) => (draped[c].y - draped[d].y) - (draped[a].y - draped[b].y))
    for (const [a, b] of [[s.start, s.end], ...ledges]) {
      const sheet = buildFallSheet(ground, draped[a], draped[b], width, gravity, maxSpeed)
      if (sheet) { sheets.push(sheet); break }
    }
  }
  return { points: draped, drops, sheets }
}

/** A horizontal launch under gravity, joining the lip to the receiving stream.
 * Reject shallow runs, impossible launch speeds and arcs that cut through a bank.
 * Terrain and liquid queries remain unchanged: this is a thin visual sheet above a cascade.
 */
export function buildFallSheet(
  ground: { heightAt(x: number, z: number): number },
  lip: Point, foot: Point, width: number, gravity: number, maxSpeed: number,
): THREE.BufferGeometry | null {
  const dx = foot.x - lip.x, dz = foot.z - lip.z
  const run = Math.hypot(dx, dz), drop = lip.y - foot.y
  if (!Number.isFinite(run) || !Number.isFinite(drop) || !Number.isFinite(width) || !Number.isFinite(gravity) || !Number.isFinite(maxSpeed) ||
      run < .1 || drop < 2 || drop / run < .8 || width <= 0 || gravity <= 0) return null
  const duration = Math.sqrt(2 * drop / gravity)
  if (run / duration > maxSpeed) return null
  const sx = -dz / run, sz = dx / run
  const positions: number[] = [], uvs: number[] = [], indices: number[] = []
  const segments = Math.min(96, Math.max(12, Math.ceil(Math.hypot(run, drop) * 2)))
  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const x = lip.x + dx * t, z = lip.z + dz * t, y = lip.y - drop * t * t
    // A slight narrowing suggests acceleration without opening holes at either end.
    const half = width * .5 * (1 - .2 * Math.sin(Math.PI * t))
    // A ridge inside the channel can clear both banks and still pierce the sheet.
    const intervals = Math.max(2, 2 * Math.ceil(half))
    for (let j = 0; j <= intervals; j++) {
      const offset = half * (2 * j / intervals - 1)
      if (ground.heightAt(x + sx * offset, z + sz * offset) > y - .05) return null
    }
    for (const sign of [-1, 1]) {
      const px = x + sx * half * sign, pz = z + sz * half * sign
      positions.push(px, y + .04, pz)
      uvs.push((sign + 1) / 2, t * duration)
    }
    if (i < segments) { const a = i * 2; indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3) }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.name = 'waterfall-sheet'
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

/** Procedural streaks move in flight-time coordinates, accelerating as the sheet falls. */
export function createFallMaterial(): THREE.MeshStandardNodeMaterial {
  const material = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, roughness: .3 })
  // Falling water: white ropes running down the sheet between clearer strands, at a scale that
  // still reads from across a valley (0.8 m strands averaged to a milky slab), carried down at
  // the fall's speed. Its sides fade over a fifth of its width, so it has no hard edge.
  const p = uv()
  const rope = (n: THREE.Node<'float'>) => { const r = float(1).sub(abs(n)).toVar(); return r.mul(r).mul(r) }
  // Pack linear travel coordinate and distance fade for the fine 17/m rope octave into one vertex varying.
  const vFall = vec2(p.y.sub(time.mul(1.2)), float(1).sub(smoothstep(80, 150, positionView.length()))).toVarying('vFall')
  const travel = vFall.x
  // Since 0.2 < 0.5, smoothstep(0, 0.2, x) * (1 - smoothstep(0.8, 1, x)) === smoothstep(0, 0.2, min(x, 1 - x)).
  const edge = smoothstep(0, .2, p.x.min(float(1).sub(p.x))).toVar()
  const ropes = Fn(() => {
    const coarse = float(0).toVar()
    // Skip both 3D Perlin noise octaves on zero-opacity sheet borders.
    If(edge.greaterThan(0.001), () => {
      const baseCoarse = rope(mx_noise_float(vec3(p.x.mul(7), travel.mul(0.6), time.mul(0.2)))).toVar()
      coarse.assign(baseCoarse)
      const w = vFall.y.toVar()
      // foam = smoothstep(0.3, 0.75, ropes): skip fine 3D Perlin noise when coarse already saturates >= 0.75.
      If(w.greaterThan(0.001).and(baseCoarse.lessThan(0.75)), () => {
        coarse.assign(max(baseCoarse, rope(mx_noise_float(vec3(p.x.mul(17), travel.mul(1.3), time.mul(0.3).add(5)))).mul(0.8).mul(w)))
      })
    })
    return coarse
  })()
  const foam = smoothstep(.3, .75, ropes).toVar()
  material.colorNode = mix(materialColor.rgb, vec3(.9, .97, 1), foam)
  material.opacityNode = edge.mul(foam.mul(.55).add(.3))
  return material
}
