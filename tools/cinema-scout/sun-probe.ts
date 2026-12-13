/**
 * Sun probes: scenes that photograph the sun from known places and hours, with the model's prediction
 * for each, so tools/cinema-scout/sun-measure.mjs can read the sun's disc from the stills and say how
 * far the model is off. Each probe is a free camera at a fixed place aimed near the predicted sun with
 * a wide lens, in clear weather, the day held (dayLength 0) at the scene's default epoch.
 *
 *   npx tsx tools/cinema-scout/sun-probe.ts --out dir --probes "archipelago:7:0:0:9.5;archipelago:7:700:800:15;..."
 * Each probe is world:seed:x:z:timeOfDay. Set SCOUT_DEFAULT_SYSTEM=1 to predict with the ephemeris's
 * default system instead of the lobby's (the model before 12 December 2026), for comparison.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { loadWorld } from './world'
import { parseArgs } from './scout'
import { skyAt } from './sky'

const { opt } = parseArgs(process.argv.slice(2))
const out = String(opt.out ?? '.'), fov = Number(opt.fov ?? 100), up = Number(opt.up ?? 40), cap = Number(opt.cap ?? 35)
mkdirSync(out, { recursive: true })
const probes = String(opt.probes).split(';').map(p => { const [kind, seed, x, z, tod] = p.split(':'); return { kind, seed: Number(seed), x: Number(x), z: Number(z), tod: Number(tod) } })
const list = probes.map((p, i) => {
  const w = loadWorld({ kind: p.kind, seed: p.seed, channel: 'beta' })
  const s = skyAt(w, p.x, p.z, p.tod).sun
  const y = Math.max(w.ground(p.x, p.z), w.liquid(p.x, p.z)) + up
  // Aim at the predicted sun, but no higher than --cap degrees (default 35), so a sun higher or lower stays in a 100 degree frame.
  const aimEl = Math.min(cap, Math.max(5, s.elevationDeg)) * Math.PI / 180, aimAz = s.azimuthDeg * Math.PI / 180
  const target: [number, number, number] = [p.x + Math.sin(aimAz) * Math.cos(aimEl) * 100, y + Math.sin(aimEl) * 100, p.z - Math.cos(aimAz) * Math.cos(aimEl) * 100]
  const name = `sunprobe-${i}-${p.kind}${p.seed}-x${p.x}-z${p.z}-t${p.tod}`
  const scene = {
    name, about: `Sun probe: the sun's disc from (${p.x}, ${p.z}) at timeOfDay ${p.tod} on ${p.kind} ${p.seed}`, channel: 'beta',
    world: { planet: p.kind, seed: p.seed, params: { 'bots.count': 0 } }, query: { weather: '0' },
    timeOfDay: p.tod, dayLength: 0, resolution: '1280x720', fps: 24, duration: 0.5, preroll: 1, quality: 3, motionBlur: false,
    camera: { type: 'free', safety: false, keys: [{ t: 0, position: [p.x, +y.toFixed(1), p.z], target: target.map(v => +v.toFixed(2)), fov }, { t: 0.5, position: [p.x, +y.toFixed(1), p.z], target: target.map(v => +v.toFixed(2)), fov }] },
  }
  writeFileSync(`${out}/${name}.json`, JSON.stringify(scene, null, 2))
  return { name, ...p, camera: { position: [p.x, y, p.z], target, fov, aspect: 1280 / 720 }, predicted: { elevationDeg: +s.elevationDeg.toFixed(2), azimuthDeg: +s.azimuthDeg.toFixed(2) } }
})
writeFileSync(`${out}/probes${process.env.SCOUT_DEFAULT_SYSTEM ? '-default' : ''}.json`, JSON.stringify(list, null, 2))
for (const p of list) console.log(p.name, JSON.stringify(p.predicted))
