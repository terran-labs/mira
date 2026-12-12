/**
 * Local cloud along straight approaches that end at a target: for each heading, the mean and largest
 * cover and the lowest column top over a stretch of the approach (cloud-column.ts).
 *   npx tsx tools/cinema-scout/approach-cover.ts --world archipelago --seed 7 --target -478.7,810.4 --headings -120:-60:5 --from 1100 --to 300
 */
import { loadWorld, dirOf } from './world'
import { parseArgs } from './scout'
import { cloudColumns } from './cloud-column'
const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: 'beta' })
const cc = cloudColumns(w), [tx, tz] = String(opt.target).split(',').map(Number)
const [h0, h1, hs] = String(opt.headings ?? '-120:-60:5').split(':').map(Number)
const from = Number(opt.from ?? 1100), to = Number(opt.to ?? 300)
for (let hd = h0; hd <= h1 + 1e-6; hd += hs) {
  const u = dirOf(hd * Math.PI / 180); let n = 0, sum = 0, mx = 0, topMin = 1e9, topMax = 0
  for (let d = from; d >= to; d -= 20) { const c = cc.at(tx - u.x * d, tz - u.z * d); n++; sum += c.cover; mx = Math.max(mx, c.cover); topMin = Math.min(topMin, c.top); topMax = Math.max(topMax, c.top) }
  const atT = cc.at(tx, tz)
  console.log(`heading ${hd}: cover mean ${(sum / n).toFixed(2)}, max ${mx.toFixed(2)}, tops ${Math.round(topMin)} to ${Math.round(topMax)}; over the target base ${Math.round(atT.base)} cover ${atT.cover.toFixed(2)}`)
}
