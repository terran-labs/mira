/**
 * Tracks that see a reference take's sun: for every space base (and monument) on the given worlds, an
 * eastward (or --heading) straight track ending over it, with the given distances at the beats (the
 * glide share k1 fixed or searched, the rest k2), and the timeOfDay that puts the true sun in each
 * beat's band. Reports true and drawn elevations (drawn at the beat's camera altitude, sky.ts) and the
 * bearing off the track, the deck heights and the highest ground under the track.
 *
 *   npx tsx tools/cinema-scout/sun-match.ts --worlds archipelago,alpine,... --dist 0,294,691,1068,1294 --k1 1 \
 *     --bands "-38:-22,10:25,48:65,55:72,46:63" --alts 549,502,423,424,135 --films 0,10.76,19.29,23.55,28.19
 *
 * Settings that change the result: the worlds and their bases, the distances, bands and altitudes,
 * the epoch and preroll, the default sky params.
 */
import { loadWorld, dirOf } from './world'
import { parseArgs } from './scout'
import { skyAt, CAPTURE_EPOCH_MS } from './sky'
import { structures } from './structures'
import { params } from '../../shared/params'
import { strataFor, deckThickness } from '../../src/fx/post/cloudLook'

const { opt } = parseArgs(process.argv.slice(2))
const kinds = String(opt.worlds ?? 'archipelago').split(','), seed = Number(opt.seed ?? 7)
const dist = String(opt.dist ?? '0,294,691,1068,1294').split(',').map(Number)
const films = String(opt.films ?? '0,10.76,19.29,23.55,28.19').split(',').map(Number)
const bands = String(opt.bands).split(',').map(b => b.split(':').map(Number))
const alts = String(opt.alts ?? '549,502,423,424,135').split(',').map(Number)
const preroll = Number(opt.preroll ?? 3.33), heading = Number(opt.heading ?? -90) * Math.PI / 180, u = dirOf(heading)
const k1s = opt.k1 !== undefined ? [Number(opt.k1)] : Array.from({ length: 17 }, (_, i) => 0.2 + i * 0.05)
const k2s = opt.k2 !== undefined ? [Number(opt.k2)] : Array.from({ length: 17 }, (_, i) => 0.2 + i * 0.05)
const only = opt.only ? String(opt.only).split(';').map(s => s.split(',').map(Number)) : null
const r1 = (v: number) => Math.round(v * 10) / 10
const rows: Record<string, unknown>[] = []
for (const kind of kinds) {
  const w = loadWorld({ kind, seed, channel: 'beta' })
  const v = (id: string) => Number(params.get(id)?.value)
  const deckBase = v('post.cloudBase') * (0.5 + v('weather.cloudElevation')), deckTop = deckBase + deckThickness(v('post.cloudDepth'), strataFor(w.data.settings.look, v('world.atmosphere')), v('post.cloudBillow'))
  const targets = only ?? structures(w).filter(s => /space-base|monument/.test(s.kind)).map(s => [s.x, s.z])
  for (const [tx, tz] of targets) {
    let best: { k1: number; k2: number; tod: number; miss: number } | null = null
    for (const k1 of k1s) for (const k2 of k2s) {
      const d = dist.map((x, i) => (i <= 1 ? x * k1 : dist[1] * k1 + (x - dist[1]) * k2)), D = d[d.length - 1]
      for (let tod = 0; tod < 24; tod += 0.05) {
        let miss = 0
        for (let i = 0; i < d.length && miss < 999; i++) {
          const back = D - d[i], x = tx - u.x * back, z = tz - u.z * back
          const e = skyAt(w, x, z, tod, CAPTURE_EPOCH_MS + (preroll + films[i]) * 1000).sun.elevationDeg
          miss += Math.max(0, bands[i][0] - e, e - bands[i][1])
        }
        // Prefer the full glide (k1), then the longest rest (k2), among equal misses.
        if (!best || miss < best.miss - 1e-9 || (Math.abs(miss - best.miss) < 1e-9 && k1 + k2 * 0.01 > best.k1 + best.k2 * 0.01)) best = { k1, k2, tod, miss }
      }
    }
    const b = best!, d = dist.map((x, i) => (i <= 1 ? x * b.k1 : dist[1] * b.k1 + (x - dist[1]) * b.k2)), D = d[d.length - 1]
    const beats = d.map((di, i) => {
      const back = D - di, x = tx - u.x * back, z = tz - u.z * back
      const s = skyAt(w, x, z, b.tod, CAPTURE_EPOCH_MS + (preroll + films[i]) * 1000, alts[i]).sun
      let off = s.azimuthDeg - ((Math.atan2(u.x, -u.z) * 180 / Math.PI + 360) % 360); off -= Math.round(off / 360) * 360
      return { film: films[i], at: [r1(x), r1(z)], trueDeg: r1(s.elevationDeg), drawnDeg: r1(s.drawnElevationDeg), offTrackDeg: r1(off) }
    })
    let hi = -Infinity
    for (let s = 0; s <= D + 1; s += 10) hi = Math.max(hi, w.ground(tx - u.x * (D - s), tz - u.z * (D - s)))
    rows.push({ world: kind, base: [r1(tx), r1(tz)], missDeg: r1(b.miss), timeOfDay: r1(b.tod * 100) / 100, k1: r1(b.k1 * 100) / 100, k2: r1(b.k2 * 100) / 100, trackM: r1(D), glideM: r1(d[1]),
      screenGlideMps: r1(d[1] / (films[1] - films[0])), start: beats[0].at, beats, deck: [Math.round(deckBase), Math.round(deckTop)], highestGroundUnderTrack: r1(hi) })
  }
}
rows.sort((a, b) => (a.missDeg as number) - (b.missDeg as number))
for (const r of rows.slice(0, Number(opt.top ?? 8))) console.log(JSON.stringify(r))
