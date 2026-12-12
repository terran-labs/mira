/**
 * The sun at a solved jet take's beats (report.remainAt: remaining distance along the heading and height),
 * true and as drawn at the jet's height, for one or more times of day; optionally against another report.
 *   npx tsx tools/cinema-stunts/sun-beats.ts report.json --target -478.7,810.4 --heading -90 --tods 19.6,19.8 --films 0,10.76,19.29,23.55,28.19
 */
import { readFileSync } from 'node:fs'
import { loadWorld, dirOf } from '../cinema-scout/world'
import { parseArgs } from '../cinema-scout/scout'
import { skyAt, CAPTURE_EPOCH_MS } from '../cinema-scout/sky'
const { pos, opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: 'beta' })
const [tx, tz] = String(opt.target).split(',').map(Number), u = dirOf(Number(opt.heading ?? -90) * Math.PI / 180)
const films = String(opt.films ?? '0,10.76,19.29,23.55,28.19').split(',').map(Number), preroll = Number(opt.preroll ?? 3.33)
for (const file of pos) {
  const r = JSON.parse(readFileSync(file, 'utf8')), rows = (r.report ?? r).remainAt
  for (const tod of String(opt.tods ?? '19.6').split(',').map(Number)) {
    const cells = rows.map((row: { remain: number; alt: number }, i: number) => {
      const x = tx - u.x * row.remain, z = tz - u.z * row.remain, s = skyAt(w, x, z, tod, CAPTURE_EPOCH_MS + (preroll + films[i]) * 1000, row.alt).sun
      return `film ${films[i]} x ${Math.round(x)}: true ${s.elevationDeg.toFixed(1)}, drawn ${s.drawnElevationDeg.toFixed(1)}`
    })
    console.log(`${file.split('/').pop()} tod ${tod}: ${cells.join(' | ')}`)
  }
}
