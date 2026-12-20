// The cold-open jet in a capture's trace: peak altitude, least ground clearance (overall and in a window),
// and the flight-path pitch and distance to a target at given film times.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
const [log, fpsS, leadS, tx, ty, tz, ...times] = process.argv.slice(2)
const fps = Number(fpsS), w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'world.arrivalCourt': 0 } })
const pts: { f: number; x: number; y: number; z: number }[] = []
for (const line of readFileSync(log, 'utf8').split('\n')) { const m = line.match(/trace frame (\d+) sub 0 .* body (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/); if (m) pts.push({ f: Number(m[1]) / fps, x: +m[2], y: +m[3], z: +m[4] }) }
const agl = (p: typeof pts[0]) => p.y - Math.max(w.ground(p.x, p.z), w.depth(p.x, p.z) > 0 ? w.liquid(p.x, p.z) : -Infinity)
const low = pts.reduce((b, p) => (agl(p) < agl(b) ? p : b)), roll = pts.filter(p => p.f >= 19.29 && p.f <= 22)
console.log(`peak altitude ${Math.max(...pts.map(p => p.y)).toFixed(0)} m; least clearance ${agl(low).toFixed(0)} m at film ${low.f.toFixed(2)}; through the roll ${Math.min(...roll.map(agl)).toFixed(0)} m`)
for (const t of times.map(Number)) {
  const i = pts.findIndex(p => p.f >= t), a = pts[Math.max(0, i - 3)], b = pts[Math.min(pts.length - 1, i + 3)], p = pts[i]
  const pitch = Math.atan2(b.y - a.y, Math.hypot(w.delta(a.x, b.x), w.delta(a.z, b.z))) * 180 / Math.PI
  console.log(`film ${t}: (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)}), path pitch ${pitch.toFixed(1)} deg, ${Math.hypot(w.delta(p.x, +tx), p.y - +ty, w.delta(p.z, +tz)).toFixed(0)} m from the target`)
}
