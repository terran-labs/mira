/**
 * Ready-made location queries. Each returns ranked candidates with a place, a heading, a suggested
 * camera and hour, and the measurements that put it there. All numbers come from the loaded world
 * (world.ts, structures.ts, scenery.ts); nothing is guessed from stills.
 */
import { activate, dirOf, headingOf, type World } from './world'
import { nearestStructure, ramps, structures, type Structure } from './structures'
import { PointGrid, scenery, sunAt, timeOfDayFor, type Mushroom } from './scenery'
import { backdrop, lineOfSight, structuresInView, sunlit, viewDistance, type Camera } from './view'
import { meadowDensity } from './meadow'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { orbitPullAway, ridge, sunriseDive } from './queries-sky'

export interface Candidate {
  rank: number
  score: number
  /** The subject's place: world metres, y on the surface (ground or water). */
  place: { x: number; y: number; z: number }
  /** Heading the subject travels, radians (game convention) and degrees. */
  heading: number
  bearingDeg: number
  /** Suggested camera: position, aim and horizontal field of view (degrees). */
  camera: { position: [number, number, number]; aim: [number, number, number]; fov: number }
  /** Local hour at the camera and the scene's `sun.timeOfDay` that gives it. */
  hour: number
  timeOfDay: number
  sun: { elevationDeg: number; azimuthDeg: number }
  why: string[]
  metrics: Record<string, number | string | boolean>
  /** Optional line the subject follows, [x, z] world metres. */
  path?: [number, number][]
}

export interface QueryOptions {
  /** Local hour wanted at the camera. */
  hour?: number
  top?: number
  /** The scene's (vertical) field of view for frame checks, degrees. */
  fov?: number
  /** Frame width over height, 16:9 by default (0.5625 for a vertical scene). */
  aspect?: number
  [k: string]: unknown
}

const R2D = 180 / Math.PI
const bearing = (h: number) => ((h * R2D) % 360 + 360) % 360
const DBG: Record<string, number> = {}
const dbg = (k: string) => { if (process.env.SCOUT_DEBUG) DBG[k] = (DBG[k] ?? 0) + 1 }
export const debugCounts = DBG
const r1 = (v: number) => Math.round(v * 10) / 10

/** A 2 m depth raster for fast scans (nearest sample). */
function depthRaster(w: World) {
  const anyW = w as World & { _depth?: { n: number; cell: number; d: Float32Array } }
  if (anyW._depth) return anyW._depth
  const cell = 2, n = Math.round(w.size / cell), d = new Float32Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) d[j * n + i] = w.depth(-w.half + i * cell, -w.half + j * cell)
  return (anyW._depth = { n, cell, d })
}
function depthAt(w: World, x: number, z: number): number {
  const r = depthRaster(w)
  const i = ((Math.round((w.wrap(x) + w.half) / r.cell) % r.n) + r.n) % r.n
  const j = ((Math.round((w.wrap(z) + w.half) / r.cell) % r.n) + r.n) % r.n
  return r.d[j * r.n + i]
}

/** Keep the best candidate within `spacing` metres of each other. */
function suppress(w: World, list: Omit<Candidate, 'rank'>[], spacing: number, top: number): Candidate[] {
  list.sort((a, b) => b.score - a.score)
  const kept: Candidate[] = []
  for (const c of list) {
    if (kept.some(k => Math.hypot(w.delta(k.place.x, c.place.x), w.delta(k.place.z, c.place.z)) < spacing)) continue
    kept.push({ ...c, rank: kept.length + 1 })
    if (kept.length >= top) break
  }
  return kept
}

let frameAspect = 16 / 9
function cameraFrom(w: World, cx: number, cy: number, cz: number, tx: number, ty: number, tz: number, fov: number): Camera {
  return { x: cx, y: cy, z: cz, tx, ty, tz, fov, aspect: frameAspect }
}

function surfaceY(w: World, x: number, z: number) { return Math.max(w.ground(x, z), w.depth(x, z) > 0 ? w.liquid(x, z) : -Infinity) }

function sunFields(w: World, x: number, z: number, hour: number) {
  const tod = timeOfDayFor(w, x, hour)
  const s = sunAt(w, x, z, tod)
  return { tod, s }
}

// ---------------------------------------------------------------------------------------------
// 1. Shoreline shelf: 3 to 6 m deep, dense kelp and coral beside a clear channel, sun behind camera.
// ---------------------------------------------------------------------------------------------
export function shelfChannel(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 12.5, fov = o.fov ?? 55, top = o.top ?? 5
  const dMin = Number(o.minDepth ?? 3), dMax = Number(o.maxDepth ?? 6), width = Number(o.width ?? 6), len = Number(o.length ?? 50)
  const sc = scenery(w), list = structures(w)
  const creatures = new PointGrid([...sc.jellies.map(j => ({ x: j.x, z: j.z })), ...sc.mantas.map(m => ({ x: m.cx, z: m.cz, manta: true }))], 32)
  const out: Omit<Candidate, 'rank'>[] = []
  const half = width / 2
  for (let z = -w.half; z < w.half; z += 6) for (let x = -w.half; x < w.half; x += 6) {
    const d0 = depthAt(w, x, z)
    if (d0 < dMin || d0 > dMax) continue
    for (let a = 0; a < 180; a += 15) {
      const h = a / R2D, u = dirOf(h), nx = -u.z, nz = u.x
      // The channel: every sample across its width and along its length 3 to 6 m deep.
      let ok = true, minD = Infinity, maxD = 0
      for (let s = -len / 2; s <= len / 2 && ok; s += 2) for (let l = -half; l <= half; l += 1.5) {
        const dd = depthAt(w, x + u.x * s + nx * l, z + u.z * s + nz * l)
        if (dd < dMin || dd > dMax) { ok = false; break }
        if (dd < minD) minD = dd
        if (dd > maxD) maxD = dd
      }
      if (!ok) continue
      // Clear of kelp inside the channel (plus a 1.5 m margin), dense kelp and coral beside it.
      let inside = 0, kelpL = 0, kelpR = 0, reefBeside = 0, weedBeside = 0
      for (const k of sc.kelp.near(x, z, len / 2 + 26)) {
        const dx = w.delta(x, k.x), dz = w.delta(z, k.z), along = dx * u.x + dz * u.z, across = dx * nx + dz * nz
        if (Math.abs(along) > len / 2) continue
        if (Math.abs(across) < half + 1.5) inside++
        else if (Math.abs(across) < half + 25) { if (across < 0) kelpL++; else kelpR++ }
      }
      if (inside > 0) continue
      for (const r of sc.reef.near(x, z, len / 2 + 30)) {
        const dx = w.delta(x, r.x), dz = w.delta(z, r.z), along = dx * u.x + dz * u.z, across = dx * nx + dz * nz
        if (Math.abs(along) <= len / 2 + 10 && Math.abs(across) > half + 1 && Math.abs(across) < half + 30) reefBeside++
      }
      for (const s of sc.seaweed.near(x, z, len / 2 + 26)) {
        const dx = w.delta(x, s.x), dz = w.delta(z, s.z), along = dx * u.x + dz * u.z, across = dx * nx + dz * nz
        if (Math.abs(along) <= len / 2 && Math.abs(across) > half + 1 && Math.abs(across) < half + 25) weedBeside++
      }
      const kelp = kelpL + kelpR
      if (kelp < Number(o.minKelp ?? 6)) continue
      const near = creatures.near(x, z, 90)
      const mantas = near.filter(c => (c as { manta?: boolean }).manta).length, jellies = near.length - mantas
      // Camera on the sun's side of the channel, looking across it, so the craft is front-lit.
      const { tod, s } = sunFields(w, x, z, hour)
      const side = (nx * s.x + nz * s.z) >= 0 ? 1 : -1
      const sea = w.liquid(x, z)
      const cx = x + nx * side * 22, cz = z + nz * side * 22
      const cam = cameraFrom(w, cx, Math.max(sea, w.ground(cx, cz)) + 2.5, cz, x, sea + 0.8, z, fov)
      const seen = structuresInView(w, cam, list)
      if (seen.length && !o.allowStructures) continue
      const score = kelp + 0.6 * reefBeside + 0.3 * weedBeside + 0.25 * Math.min(jellies, 30) + 1.5 * Math.min(mantas, 6) + (kelpL > 2 && kelpR > 2 ? 6 : 0)
      out.push({
        score, place: { x: r1(x), y: r1(sea), z: r1(z) }, heading: h, bearingDeg: bearing(h),
        camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(x), r1(sea + 0.8), r1(z)], fov },
        hour: r1(s.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(s.elevationDeg), azimuthDeg: r1(s.azimuthDeg) },
        why: [
          `channel ${len} m by ${width} m, depth ${r1(minD)} to ${r1(maxD)} m everywhere`,
          `kelp beside: ${kelpL} left, ${kelpR} right; none within ${r1(half + 1.5)} m of the line`,
          `coral and reef within 30 m: ${reefBeside}; seaweed beside: ${weedBeside}`,
          `creatures within 90 m: ${jellies} jellies, ${mantas} mantas`,
          `camera 22 m off the line on the sun's side (sun ${r1(s.elevationDeg)} deg up, azimuth ${r1(s.azimuthDeg)})`,
          seen.length ? `in frame: ${seen.map(t => t.kind).join(', ')}` : 'no structure in frame',
        ],
        metrics: { minDepth: r1(minD), maxDepth: r1(maxD), kelpLeft: kelpL, kelpRight: kelpR, reef: reefBeside, seaweed: weedBeside, jellies, mantas, structuresInView: seen.length },
        path: [[r1(x - u.x * len / 2), r1(z - u.z * len / 2)], [r1(x + u.x * len / 2), r1(z + u.z * len / 2)]],
      })
    }
  }
  return suppress(w, out, Number(o.spacing ?? 60), top)
}

// ---------------------------------------------------------------------------------------------
// Ballistics shared by the jump queries: a point mass from (s0, y0) at speed v and pitch alpha,
// along the ground direction u from origin (x, z). Returns where it meets the ground.
// ---------------------------------------------------------------------------------------------
export function flight(w: World, x: number, z: number, u: { x: number; z: number }, y0: number, v: number, alphaDeg: number, g = 9.81, clearance = 0.6) {
  const a = alphaDeg / R2D, vh = v * Math.cos(a), vy0 = v * Math.sin(a)
  let peak = y0
  for (let t = 0.02; t < 8; t += 0.02) {
    const s = vh * t, y = y0 + vy0 * t - 0.5 * g * t * t
    peak = Math.max(peak, y)
    const gx = x + u.x * s, gz = z + u.z * s
    if (y - clearance <= surfaceY(w, gx, gz)) return { t, s, x: gx, z: gz, y: surfaceY(w, gx, gz), peak, vy: vy0 - g * t }
  }
  return null
}

function trees(w: World) {
  const anyW = w as World & { _trees?: PointGrid<{ x: number; z: number; r: number }> }
  if (!anyW._trees) {
    const T = w.data.trees, a: { x: number; z: number; r: number }[] = []
    for (let i = 0; i < T.length; i += 4) a.push({ x: T[i], z: T[i + 2], r: 1.5 * T[i + 3] })
    anyW._trees = new PointGrid(a, 16)
  }
  return anyW._trees
}

// ---------------------------------------------------------------------------------------------
// 2. A rise that launches a vehicle at a given speed, then a level, sunlit run-out with a long view.
// ---------------------------------------------------------------------------------------------
export function riseRunout(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 9, fov = o.fov ?? 50, top = o.top ?? 5, v = Number(o.speed ?? 24)
  const riseMin = Number(o.riseMin ?? 1.5), riseMax = Number(o.riseMax ?? 4), runout = Number(o.runout ?? 40)
  const list = structures(w), sc = scenery(w), tr = trees(w)
  const caps = new PointGrid(sc.mushrooms, 16)
  const out: Omit<Candidate, 'rank'>[] = []
  for (let z = -w.half; z < w.half; z += 8) for (let x = -w.half; x < w.half; x += 8) {
    if (w.depth(x, z) > 0) continue
    const g0 = w.ground(x, z)
    if (w.slope(x, z) > 22) continue
    for (let a = 0; a < 360; a += 15) {
      const h = a / R2D, u = dirOf(h), nx = -u.z, nz = u.x
      // Approach: 60 m behind the crest, dry, no steeper than 14 deg, climbing over the last 30 m.
      let floor = Infinity, ok = true
      for (let s = -60; s <= -4 && ok; s += 4) {
        const px = x + u.x * s, pz = z + u.z * s
        if (w.depth(px, pz) > 0 || w.slope(px, pz) > 14) ok = false
        if (s >= -30) floor = Math.min(floor, w.ground(px, pz))
      }
      if (!ok) continue
      const rise = g0 - floor
      if (rise < riseMin || rise > riseMax) continue
      const alpha = Math.atan2(g0 - w.ground(x - u.x * 6, z - u.z * 6), 6) * R2D
      if (alpha < 3 || alpha > 20) continue
      const f = flight(w, x, z, u, g0 + 0.6, v, alpha)
      if (!f || f.t < 0.45 || f.s > 70) continue
      // Landing on ground falling no steeper than 14 deg, and the run-out after it level and dry.
      if (w.depth(f.x, f.z) > 0 || w.slope(f.x, f.z) > 14) continue
      let maxSeg = 0, lat = 0, yMin = Infinity, yMax = -Infinity
      for (let s = 0; s <= runout && ok; s += 4) {
        const px = f.x + u.x * s, pz = f.z + u.z * s
        if (w.depth(px, pz) > 0) ok = false
        const gy = w.ground(px, pz)
        yMin = Math.min(yMin, gy); yMax = Math.max(yMax, gy)
        if (s > 0) maxSeg = Math.max(maxSeg, Math.abs(gy - w.ground(px - u.x * 4, pz - u.z * 4)) / 4)
        lat = Math.max(lat, Math.abs(w.ground(px + nx * 3, pz + nz * 3) - w.ground(px - nx * 3, pz - nz * 3)) / 6)
        if (tr.count(px, pz, 6) || caps.count(px, pz, 8)) ok = false
      }
      if (!ok || maxSeg > Math.tan(6 / R2D) || lat > Math.tan(8 / R2D) || yMax - yMin > 3.5) continue
      const stopS = runout * 0.8, sx = f.x + u.x * stopS, sz = f.z + u.z * stopS
      const { clear } = nearestStructure(w, list, sx, sz)
      if (clear < 25) continue
      const { tod, s: sun } = sunFields(w, sx, sz, hour)
      if (sun.elevationDeg < 8) continue
      const lit = [0, runout / 2, runout].every(s => sunlit(w, f.x + u.x * s, w.ground(f.x + u.x * s, f.z + u.z * s) + 1, f.z + u.z * s, sun))
      if (!lit) continue
      // Camera beside the run-out on the sun's side, 35 m out, looking at the stop.
      const side = (nx * sun.x + nz * sun.z) >= 0 ? 1 : -1
      const midS = runout * 0.45, mx = f.x + u.x * midS + nx * side * 35, mz = f.z + u.z * midS + nz * side * 35
      if (w.depth(mx, mz) > 0) continue
      const cy = w.ground(mx, mz) + 1.8
      const ty = w.ground(sx, sz) + 0.8
      if (Math.abs(cy - ty) > Number(o.cameraRise ?? 10)) continue
      const cam = cameraFrom(w, mx, cy, mz, sx, ty, sz, fov)
      if (!lineOfSight(w, cam.x, cam.y, cam.z, sx, ty, sz, 0.1) || !lineOfSight(w, cam.x, cam.y, cam.z, x, g0 + 1, z, 0.1)) continue
      const seen = structuresInView(w, cam, list)
      if (seen.length && !o.allowStructures) continue
      // Backdrop: the tallest ground in sight behind the stop. With --backdropNear only within that
      // range counts (distant peaks fade in the fog); with --snow it must rise above the snow line.
      const near = Number(o.backdropNear ?? 0)
      const back = backdrop(w, cam, near > 0 ? near : 1500)
      const snowLine = terrainSnowHeight(w.data)
      const snowy = back.height >= snowLine
      if (o.snow && !snowy) continue
      const open = viewDistance(w, sx, ty + 1, sz, -nx * side, -nz * side, 1500, 0.02)
      const riseWant = Number(o.riseWant ?? 2.5)
      const score = (near > 0 ? 0 : Math.min(back.distance, 1500) / 150) + Math.max(0, back.height - cy) / 40 + (snowy ? 4 : 0) + Math.min(open, 1500) / 300 - Math.abs(rise - riseWant) - maxSeg * 20 + (f.t - 0.45) * 4
      out.push({
        score, place: { x: r1(x), y: r1(g0), z: r1(z) }, heading: h, bearingDeg: bearing(h),
        camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(sx), r1(ty), r1(sz)], fov },
        hour: r1(sun.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
        why: [
          `crest ${r1(rise)} m over the approach floor, lip pitch ${r1(alpha)} deg, approach dry and under 14 deg for 60 m`,
          `at ${v} m/s: ${r1(f.t)} s in the air, peak ${r1(f.peak - g0)} m over the crest, lands ${r1(f.s)} m on`,
          `run-out ${runout} m: steepest 4 m step ${r1(Math.atan(maxSeg) * R2D)} deg, cross-fall ${r1(Math.atan(lat) * R2D)} deg, sunlit end to end`,
          `backdrop: ground ${r1(back.height)} m high, ${Math.round(back.distance)} m behind the stop${snowy ? ', above the snow line (' + Math.round(snowLine) + ' m)' : ''}; open view ${Math.round(open)} m`,
          `nearest structure ${Math.round(clear)} m from the stop; ${seen.length ? 'in frame: ' + seen.map(t => t.kind).join(', ') : 'none in frame'}`,
        ],
        metrics: { rise: r1(rise), lipPitch: r1(alpha), airtime: r1(f.t), landX: r1(f.x), landZ: r1(f.z), stopX: r1(sx), stopZ: r1(sz), backdropHeight: r1(back.height), backdropDistance: Math.round(back.distance), structuresInView: seen.length },
        path: [[r1(x - u.x * 60), r1(z - u.z * 60)], [r1(x), r1(z)], [r1(f.x), r1(f.z)], [r1(f.x + u.x * runout), r1(f.z + u.z * runout)]],
      })
    }
  }
  return suppress(w, out, Number(o.spacing ?? 80), top)
}

// ---------------------------------------------------------------------------------------------
// 3. Launch ramps whose landing zone is dry, with the launch heading and the landing at several speeds.
// ---------------------------------------------------------------------------------------------
export function rampLanding(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 14, fov = o.fov ?? 55, top = o.top ?? 5
  const speeds = (o.speeds as number[] | undefined) ?? [16, 20, 24, 28]
  const list = structures(w)
  const out: Omit<Candidate, 'rank'>[] = []
  for (const r of ramps(w)) {
    const u = { x: r.dirX, z: r.dirZ }, nx = -u.z, nz = u.x
    const lands = speeds.map(v => ({ v, f: flight(w, r.lip.x, r.lip.z, u, r.lip.y + 0.6, v, r.lipAngleDeg) }))
    const detail = lands.map(({ v, f }) => {
      if (!f) return { v, dry: false, s: NaN, slope: NaN, x: NaN, z: NaN }
      let dry = true, steep = 0
      for (let l = -4; l <= 4; l += 2) for (let s = -6; s <= 20; s += 2) {
        const px = f.x + u.x * s + nx * l, pz = f.z + u.z * s + nz * l
        if (w.depth(px, pz) > 0) dry = false
        steep = Math.max(steep, w.slope(px, pz))
      }
      return { v, dry, s: f.s, slope: steep, x: f.x, z: f.z, t: f.t, peak: f.peak - r.lip.y }
    })
    const dryCount = detail.filter(d => d.dry).length
    let approachOk = true
    for (let s = 4; s <= 50; s += 2) { const px = r.lip.x - u.x * (s + 35), pz = r.lip.z - u.z * (s + 35); if (w.depth(px, pz) > 0 || w.slope(px, pz) > 16) approachOk = false }
    const best = detail.find(d => d.dry) ?? detail[0]
    const { tod, s: sun } = sunFields(w, r.lip.x, r.lip.z, hour)
    const side = (nx * sun.x + nz * sun.z) >= 0 ? 1 : -1
    const ax = (r.lip.x + best.x) / 2, az = (r.lip.z + best.z) / 2
    const cx = ax + nx * side * 40, cz = az + nz * side * 40
    const cam = cameraFrom(w, cx, surfaceY(w, cx, cz) + 3, cz, ax, r.lip.y + 3, az, fov)
    const seen = structuresInView(w, cam, list).filter(s => Math.hypot(w.delta(s.x, r.placement.x), w.delta(s.z, r.placement.z)) > 1)
    out.push({
      score: dryCount * 10 + (approachOk ? 5 : 0) - seen.length + (r.kind === 'launch-ramp' ? 30 : 0),
      place: { x: r1(r.lip.x), y: r1(r.lip.y), z: r1(r.lip.z) }, heading: r.heading, bearingDeg: r1(r.bearingDeg),
      camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(ax), r1(r.lip.y + 3), r1(az)], fov },
      hour: r1(sun.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
      why: [
        `${r.kind} at (${Math.round(r.placement.x)}, ${Math.round(r.placement.z)})${r.kind === 'launch-ramp' ? '' : ' (lip pitch estimated from the mesh; landings approximate)'}, lip ${r1(r.lip.y - w.ground(r.lip.x, r.lip.z))} m over the ground, pitch ${r1(r.lipAngleDeg)} deg`,
        `launch heading ${r1(r.bearingDeg)} deg (toward ${Math.round(r.lip.x + u.x * 60)}, ${Math.round(r.lip.z + u.z * 60)}); run in from (${Math.round(r.approach.x)}, ${Math.round(r.approach.z)})`,
        ...detail.map(d => `at ${d.v} m/s: lands ${r1(d.s)} m past the lip at (${Math.round(d.x)}, ${Math.round(d.z)}), ${d.dry ? 'dry' : 'WET'}, steepest ${r1(d.slope)} deg`),
        approachOk ? 'approach dry and under 16 deg' : 'approach has water or a steep stretch',
        seen.length ? `in frame: ${seen.map(t => t.kind).join(', ')}` : 'no other structure in frame',
      ],
      metrics: { kind: r.kind, lipHeight: r1(r.lip.y - w.ground(r.lip.x, r.lip.z)), lipPitch: r1(r.lipAngleDeg), dryLandings: dryCount, approachOk, approachX: r1(r.approach.x), approachZ: r1(r.approach.z) },
      path: [[r1(r.approach.x), r1(r.approach.z)], [r1(r.lip.x), r1(r.lip.z)], ...detail.filter(d => Number.isFinite(d.x)).map(d => [r1(d.x), r1(d.z)] as [number, number])],
    })
  }
  return suppress(w, out, 10, top)
}

// ---------------------------------------------------------------------------------------------
// 4. A flowery meadow with distant hills and no structure within a radius.
// ---------------------------------------------------------------------------------------------
export function meadow(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 15, fov = o.fov ?? 55, top = o.top ?? 5, clearR = Number(o.clear ?? 300)
  const list = structures(w), dens = meadowDensity(w)
  const out: Omit<Candidate, 'rank'>[] = []
  for (let z = -w.half; z < w.half; z += 16) for (let x = -w.half; x < w.half; x += 16) {
    const f = dens.at(x, z, 20)
    if (f < Number(o.minFlowers ?? 0.2)) continue
    if (w.slope(x, z) > 12 || w.depth(x, z) > 0) continue
    if (nearestStructure(w, list, x, z).clear < clearR) continue
    const g = w.ground(x, z), { tod, s: sun } = sunFields(w, x, z, hour)
    // Look toward the best hills: sample bearings, take the one with the tallest visible ground 300 m+ away.
    let best = { h: 0, height: -Infinity, dist: 0 }
    for (let a = 0; a < 360; a += 20) {
      const u = dirOf(a / R2D)
      const cam = cameraFrom(w, x - u.x * 12, g + 1.6, z - u.z * 12, x, g + 0.5, z, fov)
      const b = backdrop(w, cam)
      // Prefer the sun behind or beside the camera (front or side light on the flowers).
      const light = -(u.x * sun.x + u.z * sun.z)
      const val = (b.distance >= 250 ? b.height - g : -50) + light * 15
      if (val > best.height) best = { h: a / R2D, height: val, dist: b.distance }
    }
    const u = dirOf(best.h)
    const cam = cameraFrom(w, x - u.x * 12, g + 1.6, z - u.z * 12, x, g + 0.5, z, fov)
    const seen = structuresInView(w, cam, list)
    if (seen.length && !o.allowStructures) continue
    const b = backdrop(w, cam)
    out.push({
      score: f * 20 + Math.max(0, b.height - g) / 20 + Math.min(b.distance, 1500) / 300,
      place: { x: r1(x), y: r1(g), z: r1(z) }, heading: best.h, bearingDeg: bearing(best.h),
      camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(x), r1(g + 0.5), r1(z)], fov },
      hour: r1(sun.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
      why: [
        `flower share within 20 m ${Math.round(f * 100)}% of cells (the game's own wildflower rule)`,
        `hills: ground ${r1(b.height)} m high (${r1(b.height - g)} m above the meadow) ${Math.round(b.distance)} m away on the camera's line`,
        `slope ${r1(w.slope(x, z))} deg; nearest structure over ${clearR} m away`,
      ],
      metrics: { flowers: Math.round(f * 100) / 100, hillHeight: r1(b.height - g), hillDistance: Math.round(b.distance), structuresInView: seen.length },
    })
  }
  return suppress(w, out, Number(o.spacing ?? 120), top)
}

// ---------------------------------------------------------------------------------------------
// 5. A small rise that would land a buggy on a giant mushroom cap.
// ---------------------------------------------------------------------------------------------
export function mushroomHop(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 14, fov = o.fov ?? 50, top = o.top ?? 5, vMax = Number(o.maxSpeed ?? 26)
  const sc = scenery(w), list = structures(w), tr = trees(w), caps = new PointGrid(sc.mushrooms, 16)
  const out: Omit<Candidate, 'rank'>[] = []
  for (const m of sc.mushrooms) {
    if (!m.giant || m.cap < Number(o.minCap ?? 1.5)) continue
    const capTop = m.y + m.height
    for (let a = 0; a < 360; a += 10) {
      const h = a / R2D, u = dirOf(h)
      // Launch points 8 to 45 m before the cap centre on a crest or bump (ground rises into it and
      // falls away after it), near or above the cap's top, so a modest speed carries onto it.
      for (let d = 8; d <= Number(o.reach ?? 90); d += 1) {
        const lx = m.x - u.x * d, lz = m.z - u.z * d
        if (w.depth(lx, lz) > 0) continue
        const gy = w.ground(lx, lz)
        const alpha = Math.atan2(gy - w.ground(lx - u.x * 4, lz - u.z * 4), 4) * R2D
        const after = Math.atan2(w.ground(lx + u.x * 4, lz + u.z * 4) - gy, 4) * R2D
        if (alpha < -12 || alpha > 28 || after > alpha - 4) continue
        const rise = gy - Math.min(w.ground(lx - u.x * 12, lz - u.z * 12), w.ground(lx - u.x * 8, lz - u.z * 8)) + 4 * Math.tan(-Math.min(0, alpha) / R2D) * 3
        if (rise < 0.4 || rise > 6) continue
        const y0 = gy + 0.6, dx = d - 1, dy = capTop + 0.5 - y0, ar = alpha / R2D
        if (dy < -40 || dy > 4) continue
        // Speed that puts the arc's descent onto the cap top 1 m short of its centre: solve the ballistic.
        const den = 2 * Math.cos(ar) ** 2 * (dx * Math.tan(ar) - dy)
        if (den <= 0) continue
        const v = Math.sqrt(9.81 * dx * dx / den)
        if (!(v > 6 && v < vMax)) { dbg('speed'); continue }
        // The arc must clear the ground and other mushrooms, and be descending over the cap.
        let clear = true
        const vh = v * Math.cos(ar), vy = v * Math.sin(ar)
        for (let s = 1; s < dx - m.cap; s += 1) {
          const t = s / vh, y = y0 + vy * t - 4.905 * t * t, px = lx + u.x * s, pz = lz + u.z * s
          if (y - 0.6 < w.ground(px, pz)) { clear = false; break }
          for (const c of caps.near(px, pz, 8)) if (c !== m && Math.hypot(c.x - px, c.z - pz) < c.cap + 1 && y < c.y + c.height + 0.5) clear = false
          if (tr.count(px, pz, 3)) clear = false
          if (!clear) break
        }
        if (!clear) { dbg('arc'); continue }
        const tLand = dx / vh, vyLand = vy - 9.81 * tLand
        if (vyLand > -1) { dbg('notFalling'); continue }
        // Run-up: 50 m behind the launch, dry and drivable.
        let runOk = true
        for (let s = 2; s <= 50; s += 4) { const px = lx - u.x * s, pz = lz - u.z * s; if (w.depth(px, pz) > 0 || w.slope(px, pz) > 18 || tr.count(px, pz, 2.5)) runOk = false }
        if (!runOk) { dbg('runup'); continue }
        const nx = -u.z, nz = u.x
        const { tod, s: sun } = sunFields(w, m.x, m.z, hour)
        const side = (nx * sun.x + nz * sun.z) >= 0 ? 1 : -1
        const ax = (lx + m.x) / 2, az = (lz + m.z) / 2
        const cx = ax + nx * side * 28, cz = az + nz * side * 28
        const cam = cameraFrom(w, cx, surfaceY(w, cx, cz) + 2, cz, ax, capTop, az, fov)
        const seen = structuresInView(w, cam, list)
        if (seen.length && !o.allowStructures) { dbg('structure'); continue }
        dbg('kept')
        const score = 20 - Math.abs(v - 14) * 0.6 - Math.abs(rise - 2.5) + m.cap - (seen.length ? 5 : 0)
        out.push({
          score, place: { x: r1(lx), y: r1(gy), z: r1(lz) }, heading: h, bearingDeg: bearing(h),
          camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(ax), r1(capTop), r1(az)], fov },
          hour: r1(sun.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
          why: [
            `giant mushroom at (${r1(m.x)}, ${r1(m.z)}): cap top ${r1(capTop)} m (${r1(m.height)} m tall), cap radius ${r1(m.cap)} m`,
            `launch ${d} m before it from a ${r1(rise)} m crest pitched ${r1(alpha)} deg, ${r1(gy - capTop)} m relative to the cap top; ${r1(v)} m/s (${Math.round(v * 3.6)} km/h) lands on the cap, falling ${r1(-vyLand)} m/s`,
            'arc clears the ground, trees and other caps; 50 m run-up dry and drivable',
            'point-mass estimate: refine with tools/cinema-stunts, where the cap is the real collider',
          ],
          metrics: { capX: r1(m.x), capZ: r1(m.z), capTop: r1(capTop), capRadius: r1(m.cap), launchDistance: d, rise: r1(rise), pitch: r1(alpha), speed: r1(v), structuresInView: seen.length },
          path: [[r1(lx - u.x * 50), r1(lz - u.z * 50)], [r1(lx), r1(lz)], [r1(m.x), r1(m.z)]],
        })
      }
    }
  }
  // Launch ramps as the rise: any ramp whose arc, at some speed, comes down on a giant cap.
  for (const r of ramps(w)) {
    if (r.kind !== 'launch-ramp') continue
    const u = { x: r.dirX, z: r.dirZ }
    for (const m of sc.mushrooms) {
      if (!m.giant || m.cap < Number(o.minCap ?? 1.5)) continue
      const along = w.delta(r.lip.x, m.x) * u.x + w.delta(r.lip.z, m.z) * u.z
      const across = Math.abs(w.delta(r.lip.x, m.x) * -u.z + w.delta(r.lip.z, m.z) * u.x)
      if (along < 5 || across > m.cap * 0.6) continue
      const capTop = m.y + m.height, ar = r.lipAngleDeg / R2D, dy = capTop + 0.5 - (r.lip.y + 0.6), dx = along - 1
      const den = 2 * Math.cos(ar) ** 2 * (dx * Math.tan(ar) - dy)
      if (den <= 0) continue
      const v = Math.sqrt(9.81 * dx * dx / den)
      if (!(v > 6 && v < vMax)) continue
      dbg('ramp-kept')
      const { tod, s: sun } = sunFields(w, m.x, m.z, hour)
      const nx = -u.z, nz = u.x, side = (nx * sun.x + nz * sun.z) >= 0 ? 1 : -1
      const ax = (r.lip.x + m.x) / 2, az = (r.lip.z + m.z) / 2, cx = ax + nx * side * 30, cz = az + nz * side * 30
      out.push({
        score: 25 - Math.abs(v - 16) * 0.5 + m.cap, place: { x: r1(r.lip.x), y: r1(r.lip.y), z: r1(r.lip.z) }, heading: r.heading, bearingDeg: r1(r.bearingDeg),
        camera: { position: [r1(cx), r1(surfaceY(w, cx, cz) + 2), r1(cz)], aim: [r1(ax), r1(capTop), r1(az)], fov },
        hour: r1(sun.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
        why: [`launch ramp at (${Math.round(r.placement.x)}, ${Math.round(r.placement.z)}) points at a giant cap ${r1(along)} m past its lip; ${r1(v)} m/s lands on it`,
          `cap top ${r1(capTop)} m, radius ${r1(m.cap)} m`, 'point-mass estimate: refine with tools/cinema-stunts'],
        metrics: { capX: r1(m.x), capZ: r1(m.z), capTop: r1(capTop), capRadius: r1(m.cap), speed: r1(v), viaRamp: true },
        path: [[r1(r.approach.x), r1(r.approach.z)], [r1(r.lip.x), r1(r.lip.z)], [r1(m.x), r1(m.z)]],
      })
    }
  }
  if (!out.length) {
    // Say why: how far each large cap stands above the highest ground near it.
    const big = sc.mushrooms.filter(m => m.giant && m.cap >= Number(o.minCap ?? 1.5))
    const gaps = big.map(m => {
      let hi = -Infinity
      for (let a = 0; a < 360; a += 30) for (let d = 10; d <= 60; d += 10) { const u = dirOf(a / R2D); hi = Math.max(hi, w.ground(m.x - u.x * d, m.z - u.z * d)) }
      return m.y + m.height - hi
    }).sort((a, b) => a - b)
    console.error(`mushroom: no launch found. ${big.length} caps of ${o.minCap ?? 1.5} m radius or more; their tops stand ${gaps.length ? r1(gaps[0]) + ' to ' + r1(gaps[gaps.length - 1]) : 'n/a'} m above the highest ground within 60 m (negative means some ground is higher, but its run-up was too steep, wet or blocked), and no launch ramp points at one.`)
  }
  return suppress(w, out, Number(o.spacing ?? 20), top)
}

// ---------------------------------------------------------------------------------------------
// Kelp lane: a straight lane through water `--minDepth` to `--maxDepth` deep, clear of kelp by
// `--clear` metres from a hull `--hull` metres half-wide, ranked by how much kelp stands within
// `--reach` metres of it (what fills a submerged frame), with creatures near and no structure.
// ---------------------------------------------------------------------------------------------
export function kelpLane(w: World, o: QueryOptions = {}): Candidate[] {
  activate(w)
  frameAspect = Number(o.aspect ?? 16 / 9)
  const hour = o.hour ?? 12.5, fov = o.fov ?? 55, top = o.top ?? 5
  const dMin = Number(o.minDepth ?? 4), dMax = Number(o.maxDepth ?? 8), len = Number(o.length ?? 50)
  const clear = Number(o.clear ?? 3) + Number(o.hull ?? 1.3), reach = Number(o.reach ?? 15)
  const sc = scenery(w), list = structures(w)
  const creatures = new PointGrid([...sc.jellies.map(j => ({ x: j.x, z: j.z })), ...sc.mantas.map(m => ({ x: m.cx, z: m.cz, manta: true }))], 32)
  const out: Omit<Candidate, 'rank'>[] = []
  for (let z = -w.half; z < w.half; z += 6) for (let x = -w.half; x < w.half; x += 6) {
    const d0 = depthAt(w, x, z)
    if (d0 < dMin || d0 > dMax) continue
    if (sc.kelp.count(x, z, len / 2 + reach) < 8) continue
    for (let a = 0; a < 180; a += 10) {
      const h = a / R2D, u = dirOf(h), nx = -u.z, nz = u.x
      let ok = true, minD = Infinity, maxD = 0
      for (let s = -len / 2; s <= len / 2 && ok; s += 2) {
        const dd = depthAt(w, x + u.x * s, z + u.z * s)
        if (dd < dMin || dd > dMax) ok = false
        minD = Math.min(minD, dd); maxD = Math.max(maxD, dd)
      }
      if (!ok) continue
      let near = 0, minClear = Infinity, tall = 0
      for (const k of sc.kelp.near(x, z, len / 2 + reach + 2)) {
        const dx = w.delta(x, k.x), dz = w.delta(z, k.z), along = dx * u.x + dz * u.z, across = Math.abs(dx * nx + dz * nz)
        // Clearance is to the kelp's fronds: its stalk distance less its spread (girth x frond, SceneryCatalog.kelp radius 1).
        const sa = Math.max(0, Math.abs(along) - len / 2), dist = Math.hypot(sa, across)
        minClear = Math.min(minClear, dist - k.girth * Number(o.frond ?? 1))
        if (dist <= reach) { near++; if (k.height >= 0.6 * w.depth(k.x, k.z)) tall++ }
      }
      if (minClear < clear) continue
      const cr = creatures.near(x, z, 90), mantas = cr.filter(c => (c as { manta?: boolean }).manta).length, jellies = cr.length - mantas
      const { tod, s } = sunFields(w, x, z, hour)
      const side = (nx * s.x + nz * s.z) >= 0 ? 1 : -1, sea = w.liquid(x, z)
      const cx = x + nx * side * 20, cz = z + nz * side * 20
      const cam = cameraFrom(w, cx, Math.max(sea, w.ground(cx, cz)) + 2.5, cz, x, sea - 2.5, z, fov)
      const seen = structuresInView(w, cam, list)
      if (seen.length && !o.allowStructures) continue
      out.push({
        score: near + 0.5 * tall + 0.2 * Math.min(jellies, 30) + 1.5 * Math.min(mantas, 6),
        place: { x: r1(x), y: r1(sea), z: r1(z) }, heading: h, bearingDeg: bearing(h),
        camera: { position: [r1(cam.x), r1(cam.y), r1(cam.z)], aim: [r1(x), r1(sea - 2.5), r1(z)], fov },
        hour: r1(s.localHour), timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(s.elevationDeg), azimuthDeg: r1(s.azimuthDeg) },
        why: [
          `lane ${len} m, ${r1(minD)} to ${r1(maxD)} m deep; nearest kelp fronds ${r1(minClear)} m from the centreline (${r1(minClear - Number(o.hull ?? 1.3))} m from the hull)`,
          `kelp within ${reach} m of the lane: ${near} (${tall} reaching at least 60% of the water depth)`,
          `creatures within 90 m: ${jellies} jellies, ${mantas} mantas`,
          seen.length ? `in frame: ${seen.map(t => t.kind).join(', ')}` : 'no structure in frame',
        ],
        metrics: { kelpNear: near, kelpTall: tall, laneClear: r1(minClear), minDepth: r1(minD), maxDepth: r1(maxD), jellies, mantas, structuresInView: seen.length,
          settings: 'world.spaceBases, water.surfBreaks (beta), sun.timeOfDay' },
        path: [[r1(x - u.x * len / 2), r1(z - u.z * len / 2)], [r1(x + u.x * len / 2), r1(z + u.z * len / 2)]],
      })
    }
  }
  return suppress(w, out, Number(o.spacing ?? 60), top)
}

export const QUERIES: Record<string, { run: (w: World, o: QueryOptions) => Candidate[]; about: string }> = {
  shelf: { run: shelfChannel, about: 'shoreline shelf 3 to 6 m deep, dense kelp and coral beside a clear channel, sun on the camera side, no structure in view' },
  rise: { run: riseRunout, about: 'a rise that launches a vehicle at --speed, then a level sunlit run-out with a long view behind it' },
  ramp: { run: rampLanding, about: 'launch ramps with dry landing zones, launch heading and landing per speed' },
  meadow: { run: meadow, about: 'a flowery meadow with distant hills and no structure within --clear metres' },
  mushroom: { run: mushroomHop, about: 'a small rise that lands a buggy on a giant mushroom cap' },
  ridge: { run: (w, o) => ridge(w, o), about: 'a drivable hilltop or ridge to stop on, sun on the camera side, a tall distant backdrop with depth' },
  sunrise: { run: (w, o) => sunriseDive(w, o), about: 'a jet dive toward a landmark (--landmark, --distance) with a low sun ahead along the whole path' },
  kelplane: { run: kelpLane, about: 'a lane --minDepth to --maxDepth deep (4 to 8), --clear m from hull to kelp fronds (3), ranked by kelp within --reach m (15): a kelp-filled submerged frame' },
  orbit: { run: (w, o) => orbitPullAway(w, o), about: 'an orbit pull-away climbing above a beach: heading and pitch that frame the sun and neighbouring planets' },
}
export type { Mushroom, Structure }
export { headingOf }
