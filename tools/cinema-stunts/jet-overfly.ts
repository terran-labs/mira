// When and how high the cold-open jet passes over the skydeck's other image on the way (the course is longer than the tile).
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const d = JSON.parse(readFileSync(process.argv[2], 'utf8')), f = d.fragment, pl = f.bots.cues[0].place
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'bots.count': 0 } })
const st = await makeStage(w, 640, 0, 3000)
const s = st.run({ kind: 'jet', start: { x: pl.at[0], z: pl.at[2], heading: 0 }, startY: pl.at[1], settle: 1, fps: f.fps, place: { at: pl.at, headingDeg: 0, speed: pl.speed }, axes: f.axes, input: f.input, duration: f.lead + f.duration })
for (const k of s) { const zw = ((k.z + 1024) % 2048 + 2048) % 2048 - 1024; if (Math.abs(zw + 219) < 4) console.log('over the skydeck at film', (k.t - f.lead).toFixed(2), 's, height', k.y.toFixed(0), 'm, z', k.z.toFixed(0)) }
let worst = { agl: Infinity, t: 0, x: 0, y: 0, z: 0 }
for (const k of s) { if (k.t < f.lead) continue; const agl = k.y - w.ground(k.x, k.z); if (agl < worst.agl) worst = { agl, t: k.t - f.lead, x: k.x, y: k.y, z: k.z } }
console.log('lowest over the ground:', worst.agl.toFixed(0), 'm at film', worst.t.toFixed(2), 'pos', worst.x.toFixed(0), worst.y.toFixed(0), worst.z.toFixed(0), 'ground', w.ground(worst.x, worst.z).toFixed(0))
let worstL = { agl: Infinity, t: 0, x: 0, y: 0, z: 0, liq: 0, dep: 0 }
for (const k of s) { if (k.t < f.lead) continue; const top = Math.max(w.ground(k.x, k.z), w.depth(k.x, k.z) > 0 ? w.liquid(k.x, k.z) : -Infinity); const agl = k.y - top; if (agl < worstL.agl) worstL = { agl, t: k.t - f.lead, x: k.x, y: k.y, z: k.z, liq: w.liquid(k.x, k.z), dep: w.depth(k.x, k.z) } }
console.log('lowest over ground or liquid:', worstL.agl.toFixed(0), 'm at film', worstL.t.toFixed(2), 'pos', worstL.x.toFixed(0), worstL.y.toFixed(0), worstL.z.toFixed(0), 'liquid', worstL.liq.toFixed(0), 'depth', worstL.dep.toFixed(0))
