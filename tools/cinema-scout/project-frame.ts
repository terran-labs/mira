// Where world points land in a camera frame (three.js PerspectiveCamera.lookAt, as CameraPath poses it):
// screen x, y from -1 (left/bottom) to 1 (right/top), and whether inside the frame.
import * as THREE from 'three/webgpu'
import { loadWorld } from './world'
import { structures } from './structures'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { seaLevel } from '../../src/world/seaLevel'
const [kind, seed, channel, cx, cy, cz, tx, ty, tz, fov] = process.argv.slice(2)
const w = loadWorld({ kind, seed: Number(seed), channel: channel === 'beta' ? 'beta' : 'production' })
const cam = new THREE.PerspectiveCamera(Number(fov), 16 / 9, 0.1, 5000)
cam.position.set(+cx, +cy, +cz); cam.lookAt(+tx, +ty, +tz); cam.updateMatrixWorld(); cam.updateProjectionMatrix()
const pts = [...structures(w).map(s => ({ name: s.kind, x: s.x, y: s.y + 4, z: s.z, r: s.radius })), { name: 'arrival-court (beta, around the pad)', x: 305, y: 20, z: -231, r: 88 },
  ...buildSunkenLayout(w.data, seaLevel()).map(s => ({ name: `sunken ${s.kind}`, x: s.x, y: s.y, z: s.z, r: s.radius }))]
for (const p of pts) {
  // Nearest image across the wrap.
  const x = +cx + w.delta(+cx, p.x), z = +cz + w.delta(+cz, p.z)
  const v = new THREE.Vector3(x, p.y, z).project(cam)
  const inFrame = v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1
  if (process.argv.includes('--inFrameOnly') && !inFrame) continue
  console.log(`${p.name.padEnd(36)} (${Math.round(p.x)}, ${Math.round(p.z)}) r ${Math.round(p.r)}: screen x ${v.x.toFixed(2)}, y ${v.y.toFixed(2)}${inFrame ? '  IN FRAME' : ''}${v.z >= 1 ? ' (behind)' : ''}`)
}
