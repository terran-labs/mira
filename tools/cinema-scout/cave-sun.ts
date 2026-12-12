/**
 * Daylight down a cavern tunnel: for each candidate sky (capture epoch, timeOfDay, sun settings), the
 * sun at the mouth, how far along the tunnel the direct sun reaches the floor, the sunlit fraction of
 * the floor along the run, how much the sun moves over the take (the season clock runs with the
 * capture's Date.now), and the lowest headlight level the sun height allows (headlightDaylight.ts:
 * full at sunY 0.025 and below, off by sunY 0.125 unless the ground is dim).
 *
 * Shadows by marching from each floor point toward the sun through the cavern's own rock field
 * (cavernShape.rockField against the hill, cavernRoofAt), and beyond it the terrain.
 *
 *   npx tsx tools/cinema-scout/cave-sun.ts --world volcanic --seed 7 --take 22.5 [--param sun.spatialScale=0]
 *
 * Not yet trusted against frames: on 23m (volcanic 7, 12 December 2026) it predicted floor light to
 * 64 m, and the render lit only the last 10 to 15 m inside the mouth. The geometric march ignores the
 * renderer's shadow map (cascade reach, what the cavern mesh casts); see the week's
 * cave-light-23m-vs-prediction.md notes. Confirm any result from a frame.
 *
 * Settings that change the result: the epoch (season), sun.timeOfDay, sun.spatialScale, sun.tilt,
 * sun.azimuth, sky.lobbyCelestial, and the world (the cavern's placement and the hill).
 */
import { writeFileSync } from 'node:fs'
import { loadWorld } from './world'
import { parseArgs, worldParams } from './scout'
import { skyAt, CAPTURE_EPOCH_MS } from './sky'
import { rockField, toLocal, toWorld, centreline, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'

const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'volcanic'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const c = (w.data.caverns ?? [])[0] as CavernPlacement
// The room clock runs from the preroll's first frame; the sun is judged over [--from, --take] seconds of it
// (from the end of the preroll and lead, when the picture is on screen, to the end of the timeline).
const take = Number(opt.take ?? 22.5), from = Number(opt.from ?? 0)
const R = { value: 0, skin: 0 }
const L = { s: 0, t: 0 }
const field = (x: number, y: number, z: number) => { const l = toLocal(c, x, z, L); return rockField(c, l.s, l.t, y, cavernRoofAt(w.data, c, x, z), R).value }
/** True when the line from a floor point toward the sun stays in air for 600 m. */
function sunlit(x: number, y: number, z: number, d: readonly number[]) {
  for (let k = 0.3; k < 600; k += k < 40 ? 0.25 : 2) {
    const px = x + d[0] * k, py = y + d[1] * k, pz = z + d[2] * k
    const near = Math.hypot(px - c.x, pz - c.z) < c.length + c.chamberLong + 60
    if (near ? field(px, py, pz) > 0 : py < w.ground(px, pz)) return false
    if (py > 400) return true
  }
  return true
}
// Floor points along the centreline every 2 m from the mouth inward, and 3 across the tunnel.
const floor: { s: number; pts: [number, number, number][] }[] = []
for (let s = 0; s <= c.length + c.chamberLong; s += 2) {
  const pts: [number, number, number][] = []
  for (const dt of [-1.5, 0, 1.5]) {
    const p = toWorld(c, s, centreline(c, Math.min(s, c.length)) + dt, { x: 0, z: 0 })
    const y = w.ground(p.x, p.z) + 0.15
    if (field(p.x, y, p.z) < 0) pts.push([p.x, y, p.z])
  }
  if (pts.length) floor.push({ s, pts })
}
const smooth = (e: number) => e <= 0 ? 0 : e >= 1 ? 1 : e * e * (3 - 2 * e)
function judgeAt(epoch: number, tod: number) {
  const sky = skyAt(w, c.x, c.z, tod, epoch), d = sky.sun.dir
  const later = skyAt(w, c.x, c.z, tod, epoch + (take - from) * 1000).sun
  let lit = 0, total = 0, deepest = -1
  const bySpan: number[] = []
  for (const f of floor) {
    let n = 0
    if (d[1] > 0) for (const p of f.pts) if (sunlit(p[0], p[1], p[2], d)) n++
    lit += n; total += f.pts.length; bySpan.push(n / f.pts.length)
    if (n > 0) deepest = f.s
  }
  // Floor lit beyond 20 m: the fraction of floor samples from s 20 m onward.
  const deep = floor.filter(f => f.s >= 20), deepLit = deep.reduce((a, f, i) => a + bySpan[floor.indexOf(f)], 0) / Math.max(1, deep.length)
  return {
    epochUtc: new Date(epoch).toISOString(), timeOfDay: tod, localHour: +sky.localHour.toFixed(2),
    sun: { azimuthDeg: +sky.sun.azimuthDeg.toFixed(1), elevationDeg: +sky.sun.elevationDeg.toFixed(1) },
    sunMovesOverTake: { azimuthDeg: +(later.azimuthDeg - sky.sun.azimuthDeg).toFixed(2), elevationDeg: +(later.elevationDeg - sky.sun.elevationDeg).toFixed(2) },
    deepestLitFloorM: deepest, floorLitFraction: +(lit / Math.max(1, total)).toFixed(2), litBeyond20m: +deepLit.toFixed(2),
    // Direct light on a level floor goes as the sine of the sun's height: a grazing sun lights it dimly
    // (23 at 5 degrees: lit, yet dark in the frames). The share of full overhead sun the floor gets, beyond 20 m.
    floorLightBeyond20m: +(deepLit * Math.max(0, d[1])).toFixed(3),
    headlightAtLeast: +(d[1] <= 0.025 ? 1 : 1 - smooth((d[1] - 0.025) / 0.1)).toFixed(2),
    litBy4m: bySpan.filter((_, i) => i % 2 === 0).map(v => +v.toFixed(1)),
  }
}

/** A sky judged at the start, middle and end of the take (the room clock runs from the preroll's first frame): the worst. */
function judge(epoch: number, tod: number) {
  const at = [0, 0.5, 1].map(f => judgeAt(epoch + (from + f * (take - from)) * 1000, tod))
  const worst = at.reduce((a, b) => (b.floorLightBeyond20m < a.floorLightBeyond20m ? b : a))
  return { ...at[0], litBeyond20m: worst.litBeyond20m, floorLightBeyond20m: worst.floorLightBeyond20m, deepestLitFloorM: Math.min(...at.map(a => a.deepestLitFloorM)), floorLitFraction: Math.min(...at.map(a => a.floorLitFraction)),
    headlightRange: [Math.min(...at.map(a => a.headlightAtLeast)), Math.max(...at.map(a => a.headlightAtLeast))], sunAtEnd: at[2].sun, litBy4mAtEnd: at[2].litBy4m }
}

// The tunnel's axis, outward, as a compass bearing: the sun wants to stand there.
const outAz = (Math.atan2(-c.dirX, c.dirZ) * 180 / Math.PI + 360) % 360
console.error(`cavern mouth (${c.x.toFixed(1)}, ${c.y.toFixed(2)}, ${c.z.toFixed(1)}), into the hill (${c.dirX.toFixed(2)}, ${c.dirZ.toFixed(2)}), outward compass ${outAz.toFixed(0)}, ${floor.length} floor stations to ${floor[floor.length - 1].s} m`)

// --tod T: judge that one hour at the default epoch and stop (for checking a filmed setting).
if (opt.tod !== undefined) { console.log(JSON.stringify(judge(CAPTURE_EPOCH_MS, Number(opt.tod)))); process.exit(0) }

// Sweep: epochs across a season cycle (the declination's period on this world, found below) and hours.
const period = Number(opt.period ?? 240), estep = Number(opt.epochStep ?? 4)
const cands: { epoch: number; tod: number; az: number; el: number }[] = []
for (let e = 0; e < period; e += estep) {
  const epoch = CAPTURE_EPOCH_MS + e * 1000
  for (let tod = 0; tod < 24; tod += 0.05) {
    const s = skyAt(w, c.x, c.z, tod, epoch).sun
    let daz = s.azimuthDeg - outAz; daz -= Math.round(daz / 360) * 360
    if (s.elevationDeg > 0.5 && s.elevationDeg < Number(opt.maxEl ?? 30) && Math.abs(daz) < 25) cands.push({ epoch, tod: +tod.toFixed(2), az: s.azimuthDeg, el: s.elevationDeg })
  }
}
console.error(`${cands.length} skies with the sun 0.5 to 14 deg up within 25 deg of the tunnel axis`)
const rows = cands.map(k => judge(k.epoch, k.tod))
rows.sort((a, b) => b.floorLightBeyond20m - a.floorLightBeyond20m || b.litBeyond20m - a.litBeyond20m)
for (const r of rows.slice(0, Number(opt.top ?? 8))) console.log(JSON.stringify(r))
if (opt.json) writeFileSync(String(opt.json), JSON.stringify(rows, null, 2))
