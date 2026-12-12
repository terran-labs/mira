// Ways down from a cavern mouth: for each heading out of the apron, the steepest 3 m step over the next
// `len` metres and the drop, so a line that can be driven (or hopped) down can be chosen.
import { loadWorld, dirOf } from './world'
const w = loadWorld({ kind: 'volcanic', seed: 7 })
const [x0, z0, len] = [Number(process.argv[2] ?? 303), Number(process.argv[3] ?? -879.3), Number(process.argv[4] ?? 50)]
const rows: string[] = []
for (let a = 0; a < 360; a += 10) {
  const u = dirOf(a * Math.PI / 180)
  let steep = 0, g0 = w.ground(x0, z0), prev = g0, dry = true
  for (let d = 3; d <= len; d += 3) { const g = w.ground(x0 + u.x * d, z0 + u.z * d); steep = Math.max(steep, Math.atan2(prev - g, 3) * 180 / Math.PI); prev = g; if (w.depth(x0 + u.x * d, z0 + u.z * d) > 0) dry = false }
  const compass = ((Math.atan2(-Math.sin(a * Math.PI / 180), Math.cos(a * Math.PI / 180)) * 180 / Math.PI) + 360) % 360
  rows.push(`heading ${a} deg (compass ${Math.round(compass)}): steepest down-step ${steep.toFixed(0)} deg, drop ${(g0 - prev).toFixed(1)} m over ${len} m${dry ? '' : ', WET'}`)
}
console.log(rows.join('\n'))
