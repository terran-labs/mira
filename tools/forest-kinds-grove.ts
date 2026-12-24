/**
 * One redwood grove of a fresh Alpine world as data (#1044): its trees, an open spot inside it at
 * eye level, and the nearest road beside it, for composing a picture before the drawing work lands.
 *
 *   npx tsx tools/forest-kinds-grove.ts <seed> <grove index> <out.json>
 */
import { writeFileSync } from 'node:fs'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { SPECIES, TREE_STRIDE } from '../src/world/terrain/forest'
import { REDWOOD_FLARE_RADIUS, REDWOOD_YOUNG_FOOT_RADIUS, forestKindsOf } from '../src/world/terrain/forestKinds'
import { wrapDelta } from '../shared/wrap'

const seed = Number(process.argv[2]), index = Number(process.argv[3] ?? 0), out = process.argv[4]
applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
snapSeaLevel()
const data = generateTerrain(seed, { ...currentTerrainSettings(), forestKinds: 1 })
const s = new HeightSampler(data)
const grove = forestKindsOf(data).groves[index]
const size = data.size, t = data.trees
const r1 = (v: number) => Math.round(v * 10) / 10
const trees: { x: number; y: number; z: number; scale: number; species: string; foot: number }[] = []
for (let i = 0; i < t.length; i += TREE_STRIDE) {
  const giant = t[i + 4] === SPECIES.redwood, young = t[i + 4] === SPECIES.redwoodYoung
  if (!giant && !young) continue
  if (Math.hypot(wrapDelta(grove.x, t[i], size), wrapDelta(grove.z, t[i + 2], size)) > grove.radius * 2.2) continue
  trees.push({ x: r1(t[i]), y: r1(t[i + 1]), z: r1(t[i + 2]), scale: Math.round(t[i + 3] * 100) / 100, species: giant ? 'redwood' : 'redwoodYoung',
    foot: r1((giant ? REDWOOD_FLARE_RADIUS : REDWOOD_YOUNG_FOOT_RADIUS) * t[i + 3]) })
}
const giants = trees.filter(tr => tr.species === 'redwood')
const cx = giants.reduce((a, tr) => a + tr.x, 0) / giants.length, cz = giants.reduce((a, tr) => a + tr.z, 0) / giants.length
// The most open ground among the giants: the point within 45 m of their middle farthest from any foot.
let inside = { x: cx, z: cz, clear: 0 }
for (let dz = -45; dz <= 45; dz += 1.5) for (let dx = -45; dx <= 45; dx += 1.5) {
  if (dx * dx + dz * dz > 45 * 45) continue
  let clear = Infinity
  for (const tr of trees) clear = Math.min(clear, Math.hypot(tr.x - cx - dx, tr.z - cz - dz) - tr.foot)
  // Prefer a spot with giants close by on several sides over the emptiest corner.
  let nearGiants = 0
  for (const tr of giants) if (Math.hypot(tr.x - cx - dx, tr.z - cz - dz) < 30) nearGiants++
  const score = Math.min(clear, 9) + 0.6 * Math.min(nearGiants, 8)
  if (score > inside.clear) inside = { x: cx + dx, z: cz + dz, clear: score }
}
let insideClear = Infinity
for (const tr of trees) insideClear = Math.min(insideClear, Math.hypot(tr.x - inside.x, tr.z - inside.z) - tr.foot)
// The road point nearest the giants' middle.
let road = { x: 0, z: 0, d: Infinity, width: 0 }
for (const r of data.roads) for (let i = 0; i + 1 < r.points.length; i++) {
  const a = r.points[i], b = r.points[i + 1]
  for (let k = 0; k <= 8; k++) {
    const x = a.x + (b.x - a.x) * k / 8, z = a.z + (b.z - a.z) * k / 8
    const d = Math.hypot(wrapDelta(cx, x, size), wrapDelta(cz, z, size))
    if (d < road.d) road = { x, z, d, width: r.width }
  }
}
const pad = data.layout.spawns[0]
const at = (x: number, z: number) => ({ x: r1(x), y: r1(s.heightAt(x, z)), z: r1(z) })
const result = {
  seed, link: `alpine.${seed}`, setting: 'terrain.forestKinds=1',
  grove: { ...at(grove.x, grove.z), radius: r1(grove.radius), padGrove: !!grove.pad, trees: trees.length, giants: giants.length },
  giantsMiddle: at(cx, cz),
  arrivalPad: { ...at(pad.x, pad.z), metresFromGrove: r1(Math.hypot(wrapDelta(pad.x, grove.x, size), wrapDelta(pad.z, grove.z, size))) },
  insideSpot: { ...at(inside.x, inside.z), eyeHeight: 1.7, clearToNearestFoot: r1(insideClear), lookToward: at(cx, cz) },
  roadSpot: { ...at(road.x, road.z), roadWidth: r1(road.width), metresFromGiantsMiddle: r1(road.d), lookToward: at(cx, cz) },
  trees,
}
if (out) writeFileSync(out, JSON.stringify(result, null, 1))
console.log(JSON.stringify({ ...result, trees: `${trees.length} trees in the file` }, null, 1))
