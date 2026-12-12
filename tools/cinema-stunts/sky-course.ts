/**
 * A sky for a flight: runs a jet fragment open-loop (with the game's wind), takes its position at the
 * given game-time beats, and searches the sun settings that give each beat a wanted elevation band:
 * sun.spatialScale (the game rounds it to whole solar turns per tile, skyMath.solarCoordinates),
 * sun.tilt (latitude), sun.timeOfDay, then sun.azimuth for the bearing off the track at one beat.
 * The sky is the game's (ephemeris.surfaceSky) at the capture epoch plus the room clock at each beat.
 *
 *   npx tsx tools/cinema-stunts/sky-course.ts jet-18v-overpass.json \
 *     --beats "2.33:0:-6:-0.5,7.17:10.76:2:8,12.39:19.29:25:40,16.4:24:25:42,21.08:28.19:25:40" \
 *     --bearingAt 7.17 --bearing -20 --preroll 3
 * Each beat is game:film:minElevation:maxElevation. Settings that change the result: the fragment's
 * path, the epoch and preroll (season), sun.spatialScale, sun.tilt, sun.timeOfDay, sun.azimuth.
 */
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { parseArgs } from '../cinema-scout/scout'
import { CAPTURE_EPOCH_MS } from '../cinema-scout/sky'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { makeStage } from './sim'

const { pos, opt } = parseArgs(process.argv.slice(2))
const d = JSON.parse(readFileSync(String(pos[0]), 'utf8')), f = d.fragment, pl = f.bots.cues[0].place
const beats = String(opt.beats).split(',').map(b => { const [g, fm, lo, hi] = b.split(':').map(Number); return { game: g, film: fm, lo, hi } })
const preroll = Number(opt.preroll ?? 3), epoch = Number(opt.epoch ?? CAPTURE_EPOCH_MS)
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, channel: f.channel, params: Object.fromEntries(Object.entries(f.world.params).filter(([k]) => k.startsWith('world.'))) as Record<string, number> })
const stage = await makeStage(w, pl.at[0], pl.at[2], 3000)
const at = new Map<number, { x: number; z: number; track: number }>()
stage.run({ kind: 'jet', start: { x: pl.at[0], z: pl.at[2], heading: pl.heading * Math.PI / 180 }, startY: pl.at[1], settle: 1, fps: 50, place: { at: pl.at, headingDeg: pl.heading, speed: pl.speed },
  axes: f.axes, input: f.input, duration: Math.max(...beats.map(b => b.game)) + 0.05, wind: { epochMs: Date.UTC(2026, 11, 9) } }, s => {
  for (const b of beats) if (!at.has(b.game) && s.t >= b.game - 1e-6) at.set(b.game, { x: s.x, z: s.z, track: (Math.atan2(s.vx, -s.vz) * 180 / Math.PI + 360) % 360 })
})
const R2D = 180 / Math.PI
function sun(x: number, z: number, scale: number, tilt: number, tod: number, az: number, roomS: number) {
  const obs = { longitude: 0, latitude: 0 }, out: [number, number, number] = [0, 0, 0]
  solarCoordinates(x, z, w.size, scale, tilt, obs)
  surfaceSky(w.spec.kind, (epoch + roomS * 1000) / 1000, wrapHour(tod + obs.longitude * 12 / Math.PI), obs.latitude * R2D, az, out)
  return { el: Math.asin(Math.max(-1, Math.min(1, out[1]))) * R2D, az: (Math.atan2(out[0], -out[2]) * R2D + 360) % 360 }
}
// Elevation does not depend on sun.azimuth (it turns the sky about the vertical), so search without it.
const found: { scale: number; tilt: number; tod: number; miss: number; els: number[] }[] = []
for (const scale of [1, 2, 3, 4]) for (let tilt = 0; tilt <= 80; tilt += 0.5) for (let tod = 0; tod < 24; tod += 0.02) {
  let miss = 0
  const els = beats.map(b => { const p = at.get(b.game)!, e = sun(p.x, p.z, scale, tilt, tod, 0, preroll + b.film).el; miss += Math.max(0, b.lo - e, e - b.hi); return e })
  found.push({ scale, tilt, tod: +tod.toFixed(2), miss, els })
}
found.sort((a, b) => a.miss - b.miss)
const best = found[0]
// The azimuth that puts the sun at --bearing degrees off the track (negative: left) at --bearingAt.
const bAt = Number(opt.bearingAt ?? beats[1].game), want = Number(opt.bearing ?? -20)
const pb = at.get(bAt)!, raw = sun(pb.x, pb.z, best.scale, best.tilt, best.tod, 0, preroll + beats.find(b => b.game === bAt)!.film)
let off0 = raw.az - pb.track; off0 -= Math.round(off0 / 360) * 360
// sun.azimuth turns the sun's compass by -azimuth (checked below).
let az = ((off0 - want) % 360 + 360) % 360
const check = sun(pb.x, pb.z, best.scale, best.tilt, best.tod, az, preroll + beats.find(b => b.game === bAt)!.film)
let offC = check.az - pb.track; offC -= Math.round(offC / 360) * 360
if (Math.abs(offC - want) > 1) az = (360 - az) % 360
const rows = beats.map(b => {
  const p = at.get(b.game)!, s = sun(p.x, p.z, best.scale, best.tilt, best.tod, az, preroll + b.film)
  const s2 = sun(p.x, p.z, best.scale, best.tilt, best.tod, az, b.film === beats[beats.length - 1].film ? preroll + b.film : preroll + b.film + 0.0)
  let off = s.az - p.track; off -= Math.round(off / 360) * 360
  return { game: b.game, film: b.film, at: [Math.round(p.x), Math.round(p.z)], track: Math.round(p.track), elevationDeg: +s.el.toFixed(1), want: [b.lo, b.hi], bearingOffTrackDeg: Math.round(off), compass: Math.round(s2.az) }
})
// Season drift: the same sky with the room clock frozen at the first beat versus running.
const drift = beats.map(b => { const p = at.get(b.game)!, run = sun(p.x, p.z, best.scale, best.tilt, best.tod, az, preroll + b.film), frozen = sun(p.x, p.z, best.scale, best.tilt, best.tod, az, preroll + beats[0].film); return { film: b.film, elevationDeg: +(run.el - frozen.el).toFixed(2), azimuthDeg: +(run.az - frozen.az).toFixed(2) } })
console.log(JSON.stringify({ settings: { 'sun.spatialScale': best.scale, 'sun.tilt': best.tilt, 'sun.timeOfDay': best.tod, 'sun.azimuth': Math.round(az) }, missDeg: +best.miss.toFixed(2), beats: rows, seasonDriftVsFirstBeat: drift,
  runnersUp: found.slice(1, 6).map(r => ({ scale: r.scale, tilt: r.tilt, tod: r.tod, miss: +r.miss.toFixed(2), els: r.els.map(e => +e.toFixed(1)) })) }, null, 1))
