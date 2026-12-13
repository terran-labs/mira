/**
 * Which room-clock offset makes the model's sun match measured probes (sun-measure.mjs output): for
 * each offset (seconds past the epoch), the mean angle between the model's sun and the measured one.
 *   node tools/cinema-scout/sun-measure.mjs dir > measured.txt; npx tsx tools/cinema-scout/sun-fit.ts dir measured.txt
 */
import { readFileSync } from 'node:fs'
import { loadWorld } from './world'
import { skyAt, CAPTURE_EPOCH_MS } from './sky'
const [dir, measuredFile] = process.argv.slice(2)
const probes = JSON.parse(readFileSync(`${dir}/probes.json`, 'utf8'))
const measured = new Map<string, [number, number]>()
for (const line of readFileSync(measuredFile, 'utf8').split('\n')) { const m = line.match(/^(\S+): measured (-?[\d.]+) up at ([\d.]+)/); if (m) measured.set(m[1], [Number(m[2]), Number(m[3])]) }
const D = 180 / Math.PI, dirOf = (el: number, az: number) => [Math.sin(az / D) * Math.cos(el / D), Math.sin(el / D), -Math.cos(az / D) * Math.cos(el / D)]
const worlds = new Map<string, ReturnType<typeof loadWorld>>()
const rows: [number, number][] = []
for (let off = 0; off <= 120; off += 1) {
  let sum = 0, n = 0
  for (const p of probes) {
    const m = measured.get(p.name); if (!m) continue
    const key = `${p.kind}${p.seed}`; if (!worlds.has(key)) worlds.set(key, loadWorld({ kind: p.kind, seed: p.seed, channel: 'beta' }))
    const s = skyAt(worlds.get(key)!, p.x, p.z, p.tod, CAPTURE_EPOCH_MS + off * 1000).sun
    const a = dirOf(s.elevationDeg, s.azimuthDeg), b = dirOf(m[0], m[1])
    sum += Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * D; n++
  }
  rows.push([off, sum / n])
}
rows.sort((a, b) => a[1] - b[1])
console.log('best offsets (s, mean error deg):', rows.slice(0, 5).map(r => `${r[0]}: ${r[1].toFixed(2)}`).join(', '), '| at 0:', rows.find(r => r[0] === 0)![1].toFixed(2), '| at 1.25:', '(see 1)')
