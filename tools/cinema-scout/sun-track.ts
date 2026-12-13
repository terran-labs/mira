/**
 * A sun sequence along a straight track onto a target, with the game's normal sky (local hour from x,
 * latitude from z, the ephemeris season): for each target, the timeOfDay and track shortening (k1 for
 * the glide to the second beat, k2 after it, as shares of the reference distances) that put the sun in
 * each beat's elevation band. The track ends over the target at the last beat; heading east (+x).
 *
 *   npx tsx tools/cinema-scout/sun-track.ts --world archipelago --seed 7 --targets "811,-620;-479,810;-634,955" \
 *     --dist 0,294,691,1068,1294 --films 0,10.76,19.29,23.55,28.19 --bands "-12:-1,4:9,25:45,25:45,25:45" --preroll 3.33
 *
 * Settings that change the result: the world (size, sun.* params, season by the epoch), the targets,
 * the reference distances (the flight profile) and the bands.
 */
import { loadWorld } from './world'
import { parseArgs, worldParams } from './scout'
import { skyAt, CAPTURE_EPOCH_MS } from './sky'

const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const targets = String(opt.targets).split(';').map(s => s.split(',').map(Number))
const dist = String(opt.dist ?? '0,294,691,1068,1294').split(',').map(Number)
const films = String(opt.films ?? '0,10.76,19.29,23.55,28.19').split(',').map(Number)
const bands = String(opt.bands ?? '-12:-1,4:9,25:45,25:45,25:45').split(',').map(b => b.split(':').map(Number))
const preroll = Number(opt.preroll ?? 3.33), epoch = Number(opt.epoch ?? CAPTURE_EPOCH_MS)
const r1 = (v: number) => Math.round(v * 10) / 10
for (const [tx, tz] of targets) {
  const found: { k1: number; k2: number; tod: number; miss: number; els: number[]; azs: number[]; xs: number[] }[] = []
  for (let k1 = 0.2; k1 <= 1.001; k1 += 0.05) for (let k2 = 0.2; k2 <= 1.001; k2 += 0.05) {
    // Track x at each beat: the last beat over the target; distances before it scaled by k1 (glide) and k2.
    const d = dist.map((v, i) => (i <= 1 ? v * k1 : dist[1] * k1 + (v - dist[1]) * k2))
    const xs = d.map(v => tx - (d[d.length - 1] - v))
    for (let tod = 0; tod < 24; tod += 0.05) {
      let miss = 0
      const els: number[] = [], azs: number[] = []
      for (let i = 0; i < xs.length; i++) {
        const s = skyAt(w, xs[i], tz, tod, epoch + (preroll + films[i]) * 1000).sun
        els.push(s.elevationDeg); azs.push(s.azimuthDeg)
        miss += Math.max(0, bands[i][0] - s.elevationDeg, s.elevationDeg - bands[i][1])
      }
      found.push({ k1, k2, tod, miss, els, azs, xs })
    }
  }
  // Prefer a full match, then the longest track (the least shortening).
  found.sort((a, b) => a.miss - b.miss || (b.k1 + b.k2) - (a.k1 + a.k2))
  const best = found[0]
  const exact = found.filter(f => f.miss === 0)
  const longest = exact.sort((a, b) => (b.k1 * 1000 + b.k2) - (a.k1 * 1000 + a.k2))[0]
  const show = (f: typeof best) => ({ k1: r1(f.k1 * 100) / 100, k2: r1(f.k2 * 100) / 100, timeOfDay: r1(f.tod * 100) / 100, missDeg: r1(f.miss), start: [r1(f.xs[0]), tz], trackM: r1(f.xs[f.xs.length - 1] - f.xs[0]),
    beats: films.map((fm, i) => ({ film: fm, x: r1(f.xs[i]), elevation: r1(f.els[i]), bearingOffTrack: r1((((f.azs[i] - 90) % 360) + 540) % 360 - 180) })) })
  console.log(JSON.stringify({ target: [tx, tz], fullMatches: exact.length, best: show(best), longestFullMatch: longest ? show(longest) : null }, null, 1))
}
