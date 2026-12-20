// Structures near a flight: every built thing on the world, with distance, bearing (compass) and
// depression angle from a point on the course, and the heading change to point at it.
import { loadWorld } from './world'
import { structures } from './structures'
const [kind, seedS, channel, px, py, pz, course, extra] = process.argv.slice(2)
const params = Object.fromEntries((extra ?? '').split(',').filter(Boolean).map(kv => { const [k, v] = kv.split('='); return [k, Number(v)] }))
const w = loadWorld({ kind, seed: Number(seedS), channel: channel === 'beta' ? 'beta' : 'production', params })
const P = { x: +px, y: +py, z: +pz }
const rows = structures(w).map(s => {
  const dx = w.delta(P.x, s.x), dz = w.delta(P.z, s.z), d = Math.hypot(dx, dz)
  const comp = (Math.atan2(dx, -dz) * 180 / Math.PI + 360) % 360
  const turn = ((comp - +course) % 360 + 540) % 360 - 180
  return { kind: s.kind, at: [Math.round(s.x), Math.round(s.y), Math.round(s.z)], radius: Math.round(s.radius), dist: Math.round(d), compass: Math.round(comp), turnDeg: Math.round(turn), diveDeg: +(Math.atan2(P.y - s.y - 20, d) * 180 / Math.PI).toFixed(1) }
}).sort((a, b) => a.dist - b.dist)
for (const r of rows) console.log(JSON.stringify(r))
console.log('arrival court (beta):', JSON.stringify((w.data as unknown as { arrivalCourt?: unknown }).arrivalCourt ?? null)?.slice(0, 200), '| spawn pads', JSON.stringify(w.data.layout.spawns.map(s => [Math.round(s.x), Math.round(s.z)])))
