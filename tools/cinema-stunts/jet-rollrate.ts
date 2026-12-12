// The jet's fastest roll: full roll stick from level flight at speed, time to inverted.
import * as THREE from 'three/webgpu'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'world.arrivalCourt': 0, 'sun.spatialScale': 0 } })
const st = await makeStage(w, 0, 0, 3000)
const q = new THREE.Quaternion(), R = new THREE.Vector3(), U = new THREE.Vector3()
for (const xs of [0.6, 1]) {
  let start = -1, inv = -1, prev = 0, acc = 0
  st.run({ kind: 'jet', start: { x: 0, z: 1500, heading: 0 }, startY: 520, settle: 1, place: { at: [0, 520, 1500], headingDeg: 0, speed: 85 }, fps: 50,
    axes: [{ at: 0, z: 1 }, { at: 3, x: 0, z: 1 }, { at: 3.02, x: xs, z: 1 }], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }], duration: 5 }, (smp, v) => {
    const b = v.body.rotation(); q.set(b.x, b.y, b.z, b.w); R.set(1, 0, 0).applyQuaternion(q); U.set(0, 1, 0).applyQuaternion(q)
    const phi = Math.atan2(-R.y, U.y); let d = phi - prev; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI; prev = phi
    if (smp.t >= 3) { acc += d; if (start < 0) start = smp.t; if (inv < 0 && Math.abs(acc) >= Math.PI) inv = smp.t }
  })
  console.log(`roll stick ${xs}: inverted ${(inv - 3).toFixed(2)} s after the stick (speed 85 m/s, full throttle)`)
}
