// Run a jet fragment open-loop in the stage (with wind) and print altitude, pitch and roll rate over time.
import { readFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const d = JSON.parse(readFileSync(process.argv[2], 'utf8')), f = d.fragment, pl = f.bots.cues[0].place
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, channel: f.channel, params: Object.fromEntries(Object.entries(f.world.params).filter(([k]) => k.startsWith('world.') || k.startsWith('sun.'))) as Record<string, number> })
const st = await makeStage(w, pl.at[0], pl.at[2], 3000)
const q = new THREE.Quaternion(), F = new THREE.Vector3()
st.run({ kind: 'jet', start: { x: pl.at[0], z: pl.at[2], heading: pl.heading * Math.PI / 180 }, startY: pl.at[1], settle: 1, fps: 50, place: { at: pl.at, headingDeg: pl.heading, speed: pl.speed }, axes: f.axes, input: f.input, duration: Number(process.argv[3] ?? 21.1), wind: { epochMs: Date.UTC(2026, 11, 9) } }, (s, v) => {
  if (Math.abs(s.t * 2 - Math.round(s.t * 2)) > 0.011 || s.t < 12) return
  const b = v.body.rotation(), av = v.body.angvel(); q.set(b.x, b.y, b.z, b.w); F.set(0, 0, -1).applyQuaternion(q)
  console.log(`${s.t.toFixed(1)}: alt ${s.y.toFixed(0)} pitch ${(Math.asin(F.y) * 180 / Math.PI).toFixed(0)} roll rate ${((av.x * F.x + av.y * F.y + av.z * F.z) * 180 / Math.PI).toFixed(0)}/s up ${s.upY.toFixed(2)}`)
})
