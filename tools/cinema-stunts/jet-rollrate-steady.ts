// The jet's steady roll rate under a held roll stick, by speed and throttle: level flight placed at each speed,
// the stick held for 3 s, the mean roll rate over its last 1.5 s (deg/s, about the nose) and the speed then.
import * as THREE from 'three/webgpu'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const w = loadWorld({ kind: 'archipelago', seed: 7, channel: 'beta', params: JSON.parse(process.argv[2] ?? '{}') })
const st = await makeStage(w, 0, 0, 3000)
const q = new THREE.Quaternion(), F = new THREE.Vector3()
for (const speed of [40, 70]) for (const z of [0.3]) for (const xs of [0.6, 1]) {
  let sum = 0, n = 0, endSpeed = 0
  st.run({ kind: 'jet', start: { x: 0, z: 1500, heading: 0 }, startY: 600, settle: 1, place: { at: [0, 600, 1500], headingDeg: 0, speed }, fps: 50,
    axes: [{ at: 0, z }, { at: 1, x: 0, z }, { at: 1.02, x: xs, z }], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }], duration: 4 }, (smp, v) => {
    if (smp.t < 2.5) return
    const b = v.body.rotation(), av = v.body.angvel(), lv = v.body.linvel(); q.set(b.x, b.y, b.z, b.w); F.set(0, 0, -1).applyQuaternion(q)
    sum += (av.x * F.x + av.y * F.y + av.z * F.z) * 180 / Math.PI; n++; endSpeed = Math.hypot(lv.x, lv.y, lv.z)
  })
  console.log(`speed ${speed} m/s, throttle ${z}, roll stick ${xs}: steady roll ${(sum / Math.max(1, n)).toFixed(0)} deg/s, speed then ${endSpeed.toFixed(0)} m/s`)
}
