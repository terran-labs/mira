// Scan seeds for the mushroom query: which worlds have a launch onto a giant cap.
import { loadWorld } from '../cinema-scout/world'
import { mushroomHop } from '../cinema-scout/queries'
const kinds = (process.argv[2] ?? 'alpine,archipelago').split(','), from = Number(process.argv[3] ?? 1), to = Number(process.argv[4] ?? 40)
for (const kind of kinds) for (let seed = from; seed <= to; seed++) {
  const w = loadWorld({ kind, seed })
  const r = mushroomHop(w, { top: 2, maxSpeed: 26 })
  if (r.length) console.log(kind, seed, r.map(c => `(${c.place.x}, ${c.place.z}) bearing ${Math.round(c.bearingDeg)} -> cap (${c.metrics.capX}, ${c.metrics.capZ}) r ${c.metrics.capRadius} at ${c.metrics.speed} m/s${c.metrics.viaRamp ? ' via ramp' : ''}`).join(' | '))
}
console.log('scan done')
