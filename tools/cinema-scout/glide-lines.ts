/**
 * Parallel glide lines for a skimming pass over the cloud tops: for each lateral offset from a line
 * (a heading through a target), the local cloud column along a stretch of it (cloud-column.ts): the
 * mean cover, the tops' range and how much they wander step to step, and the cover beside the line.
 *   npx tsx tools/cinema-scout/glide-lines.ts --target -478.7,810.4 --heading -90 --from 1300 --to 450 --offsets -200:200:20
 */
import { loadWorld, dirOf } from './world'
import { parseArgs } from './scout'
import { cloudColumns } from './cloud-column'
const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: 'beta' })
const cc = cloudColumns(w), [tx, tz] = String(opt.target).split(',').map(Number), u = dirOf(Number(opt.heading ?? -90) * Math.PI / 180)
const n = { x: -u.z, z: u.x }, [o0, o1, os] = String(opt.offsets ?? '-200:200:20').split(':').map(Number)
const from = Number(opt.from ?? 1300), to = Number(opt.to ?? 450), side = Number(opt.side ?? 40)
for (let off = o0; off <= o1 + 1e-6; off += os) {
  let k = 0, cov = 0, sideCov = 0, tmin = 1e9, tmax = 0, wander = 0, prev = NaN
  for (let d = from; d >= to; d -= 10) {
    const x = tx - u.x * d + n.x * off, z = tz - u.z * d + n.z * off, c = cc.at(x, z)
    const l = cc.at(x + n.x * side, z + n.z * side), r = cc.at(x - n.x * side, z - n.z * side)
    k++; cov += c.cover; sideCov += (l.cover + r.cover) / 2; tmin = Math.min(tmin, c.top); tmax = Math.max(tmax, c.top)
    if (!Number.isNaN(prev)) wander += Math.abs(c.top - prev); prev = c.top
  }
  console.log(`offset ${off}: cover ${(cov / k).toFixed(3)}, beside ${(sideCov / k).toFixed(3)}, tops ${Math.round(tmin)} to ${Math.round(tmax)}, wander ${(wander / (k - 1)).toFixed(2)} m per 10 m`)
}
