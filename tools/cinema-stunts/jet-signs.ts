// Which way the jet's roll (x) and pitch (y) axes turn it, in flight at speed.
import * as THREE from 'three/webgpu'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta' })
const st = await makeStage(w, 640, 0, 2500)
const q = new THREE.Quaternion(), f = new THREE.Vector3(), r = new THREE.Vector3(), u = new THREE.Vector3()
for (const [name, axes] of [['x +0.6', [{ at: 0, z: 1 }, { at: 2, x: 0 }, { at: 2.3, x: 0.6 }, { at: 3.3, x: 0.6 }, { at: 3.5, x: 0 }]], ['y -0.6', [{ at: 0, z: 1 }, { at: 2, y: 0 }, { at: 2.3, y: -0.6 }, { at: 3.3, y: -0.6 }, { at: 3.5, y: 0 }]]] as const) {
  let last = ''
  st.run({ kind: 'jet', start: { x: 640, z: 1300, heading: 0 }, startY: 520, place: { at: [640, 520, 1300], headingDeg: 0, speed: 65 }, settle: 1, axes: axes as never, input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }], duration: 4 }, (s, v) => {
    if (Math.abs(s.t - 3.5) > 0.011) return
    const b = v.body.rotation(); q.set(b.x, b.y, b.z, b.w)
    f.set(0, 0, -1).applyQuaternion(q); r.set(1, 0, 0).applyQuaternion(q); u.set(0, 1, 0).applyQuaternion(q)
    last = `forward ${f.toArray().map(n => n.toFixed(2))} right ${r.toArray().map(n => n.toFixed(2))} up ${u.toArray().map(n => n.toFixed(2))}`
  })
  console.log(name, last)
}
