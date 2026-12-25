import { Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { createBody } from '../../src/world/creatures/waft/body'
import { planGarden } from '../../src/world/creatures/waft/route'
import { LOOK_MIRE } from '../../src/world/terrain/SucculentGroves'

const plants = [-3, 3].map((x, variant) => ({ x, y: .2, z: 0, scale: .49, tone: .5, variant, yaw: .9 }))
const sites = [{ x: 0, z: 0, style: 0, species: 1, plants }]

it.each(['near', 'phone'] as const)('lets a car through the cap without snapping the %s skin', detail => {
  const route = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
  const start = route.group.cycle - route.group.phase
  const cap = route.caps[0], body = createBody(42, [detail])
  const home = route.at(start + 9, [], 1024).position.clone()
  const returned = route.at(start + 14, [], 1024).position.clone()
  const skins = [body.inner, body.mantle].map(mesh => {
    const points = mesh.geometry.attributes.position
    return { mesh, points, last: Array.from({ length: points.count }, () => new Vector3()) }
  })
  // Measure every vertex in world space. A slow root can still whip a hand or the crown around.
  const p = new Vector3()
  function peak(from: number, until: number, speed = 0, angle = 0) {
    const vx = speed * Math.sin(angle), vz = speed * Math.cos(angle)
    const car = { id: BOT_ID_BASE, x: 0, z: 0, y: .9, vx, vz, hull: 1.95, radius: 1.6 }
    const traffic = speed ? [car] : []
    let max = 0
    for (let frame = 0; frame <= Math.ceil((until - from) * 60); frame++) {
      const t = from + frame / 60
      car.x = cap.x + vx * (t - 9)
      car.z = cap.z + vz * (t - 9)
      const pose = route.at(start + t, traffic, 1024)
      if (speed && t === 9) expect(Math.hypot(pose.position.x - home.x, pose.position.z - home.z)).toBeGreaterThan(0)
      if (speed && t === 14) expect(pose.position).toEqual(returned)
      body.rig.pose(start + t, pose)
      body.root.position.copy(pose.position)
      body.root.rotation.y = pose.yaw
      body.root.updateMatrixWorld(true)
      for (const { mesh, points, last } of skins) {
        for (let i = 0; i < points.count; i++) {
          mesh.applyBoneTransform(i, p.fromBufferAttribute(points, i)).applyMatrix4(mesh.matrixWorld)
          if (frame) max = Math.max(max, p.distanceToSquared(last[i]))
          last[i].copy(p)
        }
      }
    }
    return Math.sqrt(max)
  }
  try {
    // The far eye moved 6% faster when a blink coincided with a slow
    // sway. Allow 10% above her own turn, still far below a visible jump.
    const limit = peak(0, route.group.cycle / 2) * 1.1
    for (const [speed, angle] of [[2, Math.PI / 4], [4, 0], [16, Math.PI / 2]]) {
      const passing = peak(4, 14, speed, angle)
      expect.soft(passing, `${speed} m/s at ${angle} radians`).toBeLessThanOrEqual(limit)
    }
  } finally { body.dispose() }
})
