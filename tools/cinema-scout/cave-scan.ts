/**
 * Caverns whose mouth opens onto a drivable downhill slope: for every cavern on the given world kinds
 * and seeds, the ground in front of the mouth along the exit (and +-15 deg) over `--len` metres: the
 * steepest 3 m down-step, the drop, water, and the sun at the mouth. Ranked; TSV out.
 *   npx tsx tools/cinema-scout/cave-scan.ts --kinds volcanic,desert,obsidian,badlands,ares --from 1 --to 30
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, dirOf, headingOf } from './world'
import { parseArgs } from './scout'
import { sunAt, timeOfDayFor } from './scenery'
import { CAVERN_LOOKS } from '../../src/world/terrain/caves/cavernLayout'

const { opt } = parseArgs(process.argv.slice(2))
const kinds = String(opt.kinds ?? 'volcanic,desert,obsidian,badlands,ares').split(',')
const from = Number(opt.from ?? 1), to = Number(opt.to ?? 30), len = Number(opt.len ?? 45)
const rows: Record<string, unknown>[] = []
for (const kind of kinds) for (let seed = from; seed <= to; seed++) {
  const w = loadWorld({ kind, seed })
  if (!CAVERN_LOOKS.includes(w.data.settings.look)) continue
  for (const c of w.data.caverns ?? []) {
    const exitH = headingOf(-c.dirX, -c.dirZ)
    let best: { off: number; steep: number; drop: number; dry: boolean; cross: number } | null = null
    for (const off of [0, -15, 15]) {
      const h = exitH + off * Math.PI / 180, u = dirOf(h), n = { x: -u.z, z: u.x }
      const x0 = c.x + -c.dirX * c.apron * 0.5, z0 = c.z + -c.dirZ * c.apron * 0.5
      let steep = 0, prev = w.ground(x0, z0), g0 = prev, dry = true, cross = 0
      for (let d = 3; d <= len; d += 3) {
        const x = x0 + u.x * d, z = z0 + u.z * d, g = w.ground(x, z)
        steep = Math.max(steep, Math.abs(Math.atan2(prev - g, 3)) * 180 / Math.PI)
        cross = Math.max(cross, Math.abs(Math.atan2(w.ground(x + n.x * 1.5, z + n.z * 1.5) - w.ground(x - n.x * 1.5, z - n.z * 1.5), 3)) * 180 / Math.PI)
        if (w.depth(x, z) > 0) dry = false
        prev = g
      }
      const cand = { off, steep, drop: g0 - prev, dry, cross }
      if (!best || (cand.dry && cand.steep < best.steep)) best = cand
    }
    const tod = timeOfDayFor(w, c.x, 14), sun = sunAt(w, c.x, c.z, tod)
    const ok = best!.dry && best!.steep <= 22 && best!.cross <= 18 && best!.drop >= 3
    rows.push({ kind, seed, mouth: [+c.x.toFixed(1), +c.y.toFixed(1), +c.z.toFixed(1)], intoHill: [+c.dirX.toFixed(2), +c.dirZ.toFixed(2)], length: c.length, chamber: [c.chamberLong, c.chamberWide],
      exitOffDeg: best!.off, steepestStepDeg: +best!.steep.toFixed(1), crossSlopeDeg: +best!.cross.toFixed(1), dropM: +best!.drop.toFixed(1), dry: best!.dry, sunAt14: +sun.elevationDeg.toFixed(0), drivable: ok })
  }
}
rows.sort((a, b) => Number(b.drivable) - Number(a.drivable) || (a.steepestStepDeg as number) - (b.steepestStepDeg as number))
for (const r of rows.slice(0, Number(opt.top ?? 15))) console.log(JSON.stringify(r))
console.error(`${rows.length} caverns, ${rows.filter(r => r.drivable).length} drivable`)
if (opt.json) writeFileSync(String(opt.json), JSON.stringify(rows, null, 2))
