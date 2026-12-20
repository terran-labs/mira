/**
 * A camera near a given composition whose frame holds no structure of any kind: monument, ramps,
 * overlooks, bases, arches, pads, and the ramps' landing strips. It keeps the original view direction
 * (within --spread degrees) toward tall ground behind, ranks by flowers within 15 m of the camera, and
 * gives a parking centre 18 to 22 m ahead on flat, clear ground.
 *   npx tsx tools/cinema-scout/clean-view.ts --world alpine --seed 7 --cam -442,19.6,-517 --target -398,34,-592 --hfov 60
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, dirOf, headingOf } from './world'
import { structures, type Structure } from './structures'
import { meadowDensity } from './meadow'
import { scenery, PointGrid } from './scenery'
import { structuresInView, backdrop, lineOfSight } from './view'
import { parseArgs, worldParams } from './scout'
const R2D = 180 / Math.PI, r1 = (v: number) => Math.round(v * 10) / 10
const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'alpine'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'beta' ? 'beta' : 'production', params: worldParams(opt.param as string[] | undefined) })
const [cx0, cy0, cz0] = String(opt.cam).split(',').map(Number), [tx0, ty0, tz0] = String(opt.target).split(',').map(Number)
const hfov = Number(opt.hfov ?? 60), aspect = 16 / 9, fov = 2 * Math.atan(Math.tan(hfov / 2 / R2D) / aspect) * R2D
const camUp = cy0 - w.ground(cx0, cz0)
// Everything built counts, and each ramp landing strip's points as small structures.
const list: Structure[] = [...structures(w)]
for (const r of w.data.roads) if (r.kind === 'ramp') for (let i = 0; i < r.points.length; i += 3) { const p = r.points[i]; list.push({ kind: 'ramp-landing-strip', x: p.x, y: p.y, z: p.z, radius: 4, height: 2 }) }
const h0 = headingOf(tx0 - cx0, tz0 - cz0), d0 = Math.hypot(tx0 - cx0, tz0 - cz0)
const original = { x: cx0, y: cy0, z: cz0, tx: tx0, ty: ty0, tz: tz0, fov }
const seenOrig = structuresInView(w, original, list, 1500).map(s => `${s.kind} (${Math.round(s.x)}, ${Math.round(s.z)})`)
const backOrig = backdrop(w, original, 1500)
const dens = meadowDensity(w), sc = scenery(w)
const trees = (() => { const T = w.data.trees, a: { x: number; z: number }[] = []; for (let i = 0; i < T.length; i += 4) a.push({ x: T[i], z: T[i + 2] }); return new PointGrid(a, 16) })()
const mush = new PointGrid(sc.mushrooms, 16)
const spread = Number(opt.spread ?? 20), radius = Number(opt.radius ?? 120)
const out: Record<string, unknown>[] = []
for (let dz = -radius; dz <= radius; dz += 4) for (let dx = -radius; dx <= radius; dx += 4) {
  const x = cx0 + dx, z = cz0 + dz
  if (w.depth(x, z) > 0 || w.slope(x, z) > 14) continue
  const y = w.ground(x, z) + camUp
  for (let a = -spread; a <= spread; a += 5) {
    const h = h0 + a / R2D, u = dirOf(h)
    const tx = x + u.x * d0, tz = z + u.z * d0, ty = w.ground(tx, tz) + (ty0 - w.ground(tx0, tz0))
    const cam = { x, y, z, tx, ty, tz, fov }
    if (structuresInView(w, cam, list, 1500).length) continue
    const back = backdrop(w, cam, 1500)
    if (back.height < backOrig.height * 0.85) continue
    // Parking centre 18 to 22 m ahead: flat, dry, clear of trees and mushrooms, in sight.
    let park: { x: number; z: number; d: number } | null = null
    for (const d of [20, 18, 22]) {
      const px = x + u.x * d, pz = z + u.z * d
      if (w.depth(px, pz) > 0 || w.slope(px, pz) > 8 || trees.count(px, pz, 4) || mush.count(px, pz, 4)) continue
      if (!lineOfSight(w, x, y, z, px, w.ground(px, pz) + 1, pz, 0.1)) continue
      park = { x: px, z: pz, d }; break
    }
    if (!park) continue
    const flowers = dens.at(x, z, 15)
    out.push({ score: flowers * 100 + back.height / 50 - Math.abs(a) / 10 - Math.hypot(dx, dz) / 60,
      camera: [r1(x), r1(y), r1(z)], target: [r1(tx), r1(ty), r1(tz)], bearingOffDeg: a, movedM: Math.round(Math.hypot(dx, dz)),
      flowerShare15m: +flowers.toFixed(2), parking: [r1(park.x), r1(w.ground(park.x, park.z)), r1(park.z)], parkingAheadM: park.d,
      backdrop: { height: r1(back.height), distance: Math.round(back.distance) } })
  }
}
out.sort((a, b) => (b.score as number) - (a.score as number))
const keep: typeof out = []
for (const c of out) { const p = c.camera as number[]; if (keep.some(k => Math.hypot((k.camera as number[])[0] - p[0], (k.camera as number[])[2] - p[2]) < 15)) continue; keep.push(c); if (keep.length >= Number(opt.top ?? 4)) break }
console.log(JSON.stringify({ original: { inFrame: seenOrig, backdrop: backOrig, flowerShare15m: +dens.at(cx0, cz0, 15).toFixed(2) }, candidates: keep }, null, 1))
if (opt.json) writeFileSync(String(opt.json), JSON.stringify({ original: { inFrame: seenOrig, backdrop: backOrig }, candidates: keep }, null, 2))
