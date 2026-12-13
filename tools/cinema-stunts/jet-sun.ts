// For a solved jet take, scan the time of day for a low sun ahead of the jet: at the jet's positions at
// given film times, the sun's elevation and its bearing relative to the course (the ephemeris, as drawn).
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { skyAt } from '../cinema-scout/sky'
import { makeStage } from './sim'
const [file, courseS, ...rest] = process.argv.slice(2)
const course = Number(courseS), times = rest.length ? rest.map(Number) : [0, 10, 19]
const d = JSON.parse(readFileSync(file, 'utf8')), f = d.fragment, pl = f.bots.cues[0].place
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, channel: f.channel, params: Object.fromEntries(Object.entries(f.world.params).filter(([k]) => k.startsWith('world.') || k.startsWith('sun.'))) as Record<string, number> })
const st = await makeStage(w, pl.at[0], pl.at[2], 3000)
const s = st.run({ kind: 'jet', start: { x: pl.at[0], z: pl.at[2], heading: pl.heading * Math.PI / 180 }, startY: pl.at[1], settle: 1, fps: f.fps, place: { at: pl.at, headingDeg: pl.heading, speed: pl.speed }, axes: f.axes, input: f.input, duration: f.lead + f.duration })
const pos = times.map(t => s.reduce((b, x) => (Math.abs(x.t - f.lead - t) < Math.abs(b.t - f.lead - t) ? x : b), s[0]))
const rel = (az: number) => ((az - course) % 360 + 540) % 360 - 180
const rows: { tod: number; worst: number; els: number[]; rels: number[]; hours: number[] }[] = []
for (let tod = 0; tod < 24; tod += 0.05) {
  const sk = pos.map(p => skyAt(w, p.x, p.z, tod)), later = pos.map(p => skyAt(w, p.x, p.z, tod + 0.1))
  const els = sk.map(k => k.sun.elevationDeg), rels = sk.map(k => rel(k.sun.azimuthDeg))
  const rising = sk.every((k, i) => later[i].sun.elevationDeg > k.sun.elevationDeg)
  if (rising && els.every(e => e >= 8 && e <= 20)) rows.push({ tod, worst: Math.max(...rels.map(Math.abs)), els, rels, hours: sk.map(k => k.localHour) })
}
rows.sort((a, b) => a.worst - b.worst)
console.log('positions', pos.map((p, i) => `film ${times[i]}: (${p.x.toFixed(0)}, ${p.y.toFixed(0)}, ${p.z.toFixed(0)})`).join('; '))
for (const r of rows.slice(0, 6)) console.log(`tod ${r.tod.toFixed(2)}: worst off-nose ${r.worst.toFixed(1)} deg | ` + times.map((t, i) => `film ${t}: elev ${r.els[i].toFixed(1)}, ${r.rels[i] >= 0 ? '+' : ''}${r.rels[i].toFixed(1)} deg off the nose, local ${r.hours[i].toFixed(2)}`).join(' | '))
if (!rows.length) console.log('no rising sun 8 to 20 deg up at all three points')
