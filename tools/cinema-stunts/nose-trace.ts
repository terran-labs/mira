// From a capture trace: the jet's track heading near a film time, against the bearing to a target.
import { readFileSync } from 'node:fs'
const [log, fpsS, tx, tz, tS] = process.argv.slice(2)
const pts: { f: number; x: number; z: number }[] = []
for (const l of readFileSync(log, 'utf8').split('\n')) { const m = l.match(/trace frame (\d+) sub 0 .* body (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/); if (m) pts.push({ f: +m[1] / +fpsS, x: +m[2], z: +m[4] }) }
const i = pts.findIndex(p => p.f >= +tS), a = pts[i - 6], b = pts[i]
const track = Math.atan2(b.x - a.x, -(b.z - a.z)) * 180 / Math.PI, toT = Math.atan2(+tx - b.x, -(+tz - b.z)) * 180 / Math.PI
console.log(`film ${tS}: track compass ${track.toFixed(1)}, target bears ${toT.toFixed(1)}, off by ${(((toT - track) % 360 + 540) % 360 - 180).toFixed(1)} deg`)
