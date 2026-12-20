/**
 * A slow drive through flowers: the densest, most colourful patch of ground-cover flowers on a world,
 * a gentle 36 m curve through it, the flowers within 1.5 m of the wheel tracks, a low camera on the
 * sun's side and the backdrop beyond it.
 *
 *   npx tsx tools/cinema-scout/flowerpath.ts --world alpine --seed 7 --hour 15 [--json out.json]
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, dirOf, type World } from './world'
import { meadowDensity, type Flower } from './meadow'
import { structures, nearestStructure } from './structures'
import { scenery, PointGrid, sunAt, timeOfDayFor } from './scenery'
import { backdrop, lineOfSight } from './view'
import { parseArgs, worldParams } from './scout'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'

const R2D = 180 / Math.PI
const r1 = (v: number) => Math.round(v * 10) / 10

function hueBin(f: Flower): number {
  const mx = Math.max(f.r, f.g, f.b), mn = Math.min(f.r, f.g, f.b)
  if (mx <= 0 || (mx - mn) / mx < 0.25) return -1
  let h = 0
  if (mx === f.r) h = ((f.g - f.b) / (mx - mn)) % 6; else if (mx === f.g) h = (f.b - f.r) / (mx - mn) + 2; else h = (f.r - f.g) / (mx - mn) + 4
  return Math.floor(((h * 60 + 360) % 360) / 30)
}

/** Points along an arc of length `len` centred at (x, z), heading h (radians), curvature k (1/m). */
function arc(x: number, z: number, h: number, k: number, len: number, step = 0.5) {
  const pts: { x: number; z: number; h: number }[] = []
  // Walk back half the length from the centre, then forward.
  let px = x, pz = z, ph = h
  for (let s = 0; s < len / 2; s += step) { ph -= k * step; const u = dirOf(ph); px -= u.x * step; pz -= u.z * step }
  for (let s = 0; s <= len; s += step) { pts.push({ x: px, z: pz, h: ph }); const u = dirOf(ph); px += u.x * step; pz += u.z * step; ph += k * step }
  return pts
}

/**
 * The view ahead along heading h from (x, z) at wheel height: how far the ground stays below the eye
 * line (`open`, metres), and the tallest peak in a +-25 deg sector between 1 and 3 km, with its
 * elevation angle from the eye (it should sit low on the horizon) and whether it is in sight.
 */
export function viewAhead(w: World, x: number, z: number, h: number, eye = 0.8, snowLine = Infinity) {
  const y = w.ground(x, z) + eye
  let open = 0
  for (const da of [-6, 0, 6]) {
    const u = dirOf(h + da / R2D)
    let d = 8
    for (; d < 3000; d += 8) if (w.ground(x + u.x * d, z + u.z * d) > y + d * 0.01) break
    open = da === 0 ? d : Math.min(open || d, d)
  }
  let peak = { height: -Infinity, elevDeg: 0, dist: 0, bearingOff: 0, snowy: false }
  for (let da = -25; da <= 25; da += 5) {
    const u = dirOf(h + da / R2D)
    for (let d = 1000; d <= 3000; d += 25) {
      const px = x + u.x * d, pz = z + u.z * d, g = w.ground(px, pz)
      if (g <= peak.height) continue
      if (!lineOfSight(w, x, y, z, px, g + 2, pz, 0, 12)) continue
      peak = { height: g, elevDeg: Math.atan2(g - y, d) * R2D, dist: d, bearingOff: da, snowy: g > snowLine }
    }
  }
  return { open, peak }
}

export function flowerPaths(w: World, o: { hour: number; top: number; len: number; trackHalf: number; reach: number; along?: boolean }) {
  const dens = meadowDensity(w), list = structures(w), sc = scenery(w)
  const trees = (() => { const T = w.data.trees, a: { x: number; z: number }[] = []; for (let i = 0; i < T.length; i += 4) a.push({ x: T[i], z: T[i + 2] }); return new PointGrid(a, 16) })()
  const mush = new PointGrid(sc.mushrooms, 16)
  // 1. Coarse density over the world.
  const cells: { x: number; z: number; d: number }[] = []
  for (let z = -w.half; z < w.half; z += 12) for (let x = -w.half; x < w.half; x += 12) {
    if (w.depth(x, z) > 0 || w.slope(x, z) > 10 || nearestStructure(w, list, x, z).clear < 60) continue
    const d = dens.at(x, z, 12)
    if (d > 0.15) cells.push({ x, z, d })
  }
  cells.sort((a, b) => b.d - a.d)
  const out: Record<string, unknown>[] = []
  const snowLine = terrainSnowHeight(w.data)
  for (const c of cells.slice(0, o.along ? 120 : 25)) {
    if (out.some(r => Math.hypot((r.centre as number[])[0] - c.x, (r.centre as number[])[1] - c.z) < 60)) continue
    const fl = dens.flowers(c.x - 35, c.z - 35, c.x + 35, c.z + 35)
    const grid = new PointGrid(fl, 4)
    // Densest 4 m spot in the patch as the path's centre.
    let best = { x: c.x, z: c.z, n: 0 }
    for (let z = c.z - 20; z <= c.z + 20; z += 2) for (let x = c.x - 20; x <= c.x + 20; x += 2) { const n = grid.count(x, z, 3); if (n > best.n) best = { x, z, n } }
    let bestPath: Record<string, unknown> | null = null, bestScore = -Infinity
    for (let a = 0; a < 360; a += 10) for (const k of [0, 1 / 40, -1 / 40, 1 / 70, -1 / 70, 1 / 120, -1 / 120]) {
      const pts = arc(best.x, best.z, a / R2D, k, o.len)
      let ok = true
      for (const p of pts) { if (w.depth(p.x, p.z) > 0 || w.slope(p.x, p.z) > 12 || trees.count(p.x, p.z, 3) || mush.count(p.x, p.z, 3)) { ok = false; break } }
      if (!ok) continue
      // Flowers within `reach` of either wheel track (tracks at +-trackHalf across the path).
      const seen = new Set<Flower>()
      for (const p of pts) {
        const nx = -dirOf(p.h).z, nz = dirOf(p.h).x
        for (const side of [-1, 1]) {
          const tx = p.x + nx * side * o.trackHalf, tz = p.z + nz * side * o.trackHalf
          for (const f of grid.near(tx, tz, o.reach)) seen.add(f)
        }
      }
      const near = [...seen], hues = new Set(near.map(hueBin).filter(h => h >= 0))
      let score = near.length + hues.size * 6, view: ReturnType<typeof viewAhead> | null = null
      if (o.along) {
        // Looking along the travel over the path's last third: open ground ahead, a peak low on the horizon, sun not ahead.
        const q = pts[Math.floor(pts.length * 2 / 3)], end = pts[pts.length - 1]
        const tod0 = timeOfDayFor(w, q.x, o.hour), s0 = sunAt(w, q.x, q.z, tod0), u = dirOf(end.h)
        const sunAhead = (u.x * s0.x + u.z * s0.z) / Math.max(1e-6, Math.hypot(s0.x, s0.z))
        if (sunAhead > 0.3) continue
        view = viewAhead(w, q.x, q.z, end.h, 0.8, snowLine)
        if (view.open < 1000 || !(view.peak.elevDeg > 1 && view.peak.elevDeg < 10) || !(view.peak.snowy || view.peak.height >= 250)) continue
        score += view.peak.height / 40 + (view.peak.snowy ? 8 : 0) + Math.min(view.open, 3000) / 300 - Math.abs(view.peak.bearingOff) / 5
      }
      if (score > bestScore) { bestScore = score; bestPath = { heading: a, curvature: k, pts, near: near.length, hues: hues.size, view } }
    }
    if (!bestPath) continue
    const pts = bestPath.pts as { x: number; z: number; h: number }[], mid = pts[Math.floor(pts.length / 2)]
    const tod = timeOfDayFor(w, mid.x, o.hour), sun = sunAt(w, mid.x, mid.z, tod)
    // Low camera 7 m off the middle of the path, looking across it: whichever side has the grander
    // backdrop, as long as the sun is not in front of the camera (front or side light on the flowers).
    const n = { x: -dirOf(mid.h).z, z: dirOf(mid.h).x }
    let pick: { side: number; back: { height: number; distance: number }; sea: number; light: number; cx: number; cy: number; cz: number } | null = null
    for (const side of [1, -1]) {
      const cx = mid.x + n.x * side * 7, cz = mid.z + n.z * side * 7, cy = w.ground(cx, cz) + 0.8
      const light = (n.x * side * sun.x + n.z * side * sun.z) / Math.max(1e-6, Math.hypot(sun.x, sun.z))  // > 0: sun behind the camera
      if (light < -0.3) continue
      const cam = { x: cx, y: cy, z: cz, tx: mid.x - n.x * side * 30, ty: w.ground(mid.x, mid.z) + 0.6, tz: mid.z - n.z * side * 30, fov: 45 }
      const back = backdrop(w, cam, 2500)
      let sea = 0
      for (let d = 10; d < 1500; d += 10) { const x = cx - n.x * side * d, z = cz - n.z * side * d; if (w.depth(x, z) > 0.5 && lineOfSight(w, cx, cy, cz, x, w.liquid(x, z) + 0.5, z, 0, 8)) { sea = d; break } }
      const val = Math.max(0, back.height - cy) / 30 + (back.height > snowLine ? 6 : 0) + (sea ? 5 : 0) + light * 2
      const cur = pick ? Math.max(0, pick.back.height - pick.cy) / 30 + (pick.back.height > snowLine ? 6 : 0) + (pick.sea ? 5 : 0) + pick.light * 2 : -Infinity
      if (val > cur) pick = { side, back, sea, light, cx, cy, cz }
    }
    if (!pick) continue
    const { side, back, sea, cx, cy, cz } = pick
    const bearing = ((Math.atan2(-n.x * side, n.z * side) * R2D) + 360) % 360
    const flowersNear = bestPath.near as number, hues = bestPath.hues as number
    if (o.along) {
      const view = bestPath.view as ReturnType<typeof viewAhead>, start = pts[0], end = pts[pts.length - 1], u0 = dirOf(start.h)
      const nx0 = -u0.z, nz0 = u0.x
      // A low tracking camera 3 m behind and 1.5 m beside the buggy (sun side), looking along the path.
      const s0 = sunAt(w, start.x, start.z, timeOfDayFor(w, start.x, o.hour)), sd = (nx0 * s0.x + nz0 * s0.z) >= 0 ? 1 : -1
      const camX = start.x - u0.x * 3 + nx0 * sd * 1.5, camZ = start.z - u0.z * 3 + nz0 * sd * 1.5
      out.push({
        score: bestScore, centre: [r1(mid.x), r1(mid.z)], flowersNearTracks: flowersNear, colours: hues, coarseDensity: +c.d.toFixed(2),
        path: { start: [r1(start.x), r1(start.z)], end: [r1(end.x), r1(end.z)], headingStartRad: +start.h.toFixed(3), headingEndRad: +end.h.toFixed(3), travelCompassEnd: Math.round(((Math.atan2(-Math.sin(end.h), Math.cos(end.h)) * R2D) % 360 + 360) % 360), curvature: bestPath.curvature, radiusM: bestPath.curvature ? Math.round(1 / Math.abs(bestPath.curvature as number)) : null,
          points: pts.filter((_, i) => i % 12 === 0).map(p => [r1(p.x), r1(p.z)]), seconds_at_2_5: +(o.len / 2.5).toFixed(1) },
        camera: { trackingStart: [r1(camX), r1(w.ground(camX, camZ) + 0.6), r1(camZ)], offset: 'about 3 m behind and 1.5 m beside the buggy on the sun side, 0.6 m up, looking along the path', side: sd > 0 ? 'right' : 'left' },
        viewAhead: { openGroundM: view.open, peakHeight: r1(view.peak.height), peakDistance: view.peak.dist, peakElevationDeg: r1(view.peak.elevDeg), peakOffTravelDeg: view.peak.bearingOff, snowy: view.peak.snowy, snowLine: Math.round(snowLine) },
        hour: o.hour, timeOfDay: Math.round(timeOfDayFor(w, mid.x, o.hour) * 100) / 100, sun: { elevationDeg: r1(sunAt(w, mid.x, mid.z, timeOfDayFor(w, mid.x, o.hour)).elevationDeg), azimuthDeg: r1(sunAt(w, mid.x, mid.z, timeOfDayFor(w, mid.x, o.hour)).azimuthDeg) },
        settings: 'terrain.flowers, cover.flowers (graphics), cover.swishRise, world.spaceBases, sun.timeOfDay',
      })
      continue
    }
    out.push({
      score: flowersNear + hues * 6 + Math.max(0, back.height - cy) / 15 + (back.height > snowLine ? 10 : 0) + (sea ? 8 : 0) + pick.light * 4,
      centre: [r1(mid.x), r1(mid.z)], flowersNearTracks: flowersNear, colours: hues, coarseDensity: +c.d.toFixed(2),
      path: { start: [r1(pts[0].x), r1(pts[0].z)], end: [r1(pts[pts.length - 1].x), r1(pts[pts.length - 1].z)], headingStartRad: +pts[0].h.toFixed(3), curvature: bestPath.curvature, radiusM: bestPath.curvature ? Math.round(1 / Math.abs(bestPath.curvature as number)) : null,
        points: pts.filter((_, i) => i % 12 === 0).map(p => [r1(p.x), r1(p.z)]) },
      camera: { position: [r1(cx), r1(cy), r1(cz)], aim: [r1(mid.x), r1(w.ground(mid.x, mid.z) + 0.6), r1(mid.z)], lookingCompass: Math.round(bearing), sunBehind: +pick.light.toFixed(2) },
      backdrop: { height: r1(back.height), distance: Math.round(back.distance), aboveSnowLine: back.height > snowLine, snowLine: Math.round(snowLine), seaInViewAt: sea || null },
      hour: o.hour, timeOfDay: Math.round(tod * 100) / 100, sun: { elevationDeg: r1(sun.elevationDeg), azimuthDeg: r1(sun.azimuthDeg) },
      settings: 'terrain.flowers, cover.flowers (graphics), world.spaceBases, sun.timeOfDay',
    })
  }
  out.sort((a, b) => (b.score as number) - (a.score as number))
  return out.slice(0, o.top)
}

async function main() {
  const { opt } = parseArgs(process.argv.slice(2))
  const w = loadWorld({ kind: String(opt.world ?? 'alpine'), seed: Number(opt.seed ?? 7), params: worldParams(opt.param as string[] | undefined) })
  const t0 = Date.now()
  const rows = flowerPaths(w, { hour: Number(opt.hour ?? 15), top: Number(opt.top ?? 3), len: Number(opt.len ?? 36), trackHalf: Number(opt.trackHalf ?? 0.8), reach: Number(opt.reach ?? 1.5), along: Boolean(opt.along) })
  for (const r of rows) console.log(JSON.stringify({ ...r, path: { ...(r.path as object), points: undefined } }))
  console.error(`${rows.length} in ${((Date.now() - t0) / 1000).toFixed(0)} s`)
  if (opt.json) writeFileSync(String(opt.json), JSON.stringify(rows, null, 2))
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
