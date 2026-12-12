// Which roads show in a camera's frame (points within the horizontal field and in sight).
import { readFileSync } from 'node:fs'
import { loadWorld } from './world'
import { structuresInView } from './view'
import type { Structure } from './structures'
const w = loadWorld({ kind: 'alpine', seed: 7 }), d = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const fov = 2 * Math.atan(Math.tan(30 * Math.PI / 180) / (16 / 9)) * 180 / Math.PI
const pts: Structure[] = []
for (const r of w.data.roads) for (let i = 0; i < r.points.length; i += 2) { const p = r.points[i]; pts.push({ kind: `road-${r.kind}`, x: p.x, y: p.y, z: p.z, radius: 3, height: 0.5 }) }
for (const c of d.candidates.slice(0, 4)) {
  const [x, y, z] = c.camera, [tx, ty, tz] = c.target
  const seen = structuresInView(w, { x, y, z, tx, ty, tz, fov }, pts, 1500)
  const near = seen.map(s => Math.hypot(s.x - x, s.z - z)).sort((a, b) => a - b)
  console.log(`camera (${x}, ${y}, ${z}): ${seen.length} road points in frame${near.length ? `, nearest ${Math.round(near[0])} m (${[...new Set(seen.map(s => s.kind))].join(', ')})` : ''}`)
}
