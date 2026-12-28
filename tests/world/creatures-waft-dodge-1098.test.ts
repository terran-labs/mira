import { Vector3 } from 'three/webgpu'
import { expect, it } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { createBody } from '../../src/world/creatures/waft/body'
import { planGarden } from '../../src/world/creatures/waft/route'
import { LOOK_MIRE } from '../../src/world/terrain/SucculentGroves'

const plants = [-3, 3].map((x, variant) => ({ x, y: .2, z: 0, scale: .49, tone: .5, variant, yaw: .9 }))
const sites = [{ x: 0, z: 0, style: 0, species: 1, plants, index: 0 }]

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
  function peak(from: number, until: number, speed = 0, angle = 0, braking?: number) {
    const vx = speed * Math.sin(angle), vz = speed * Math.cos(angle)
    const car = { id: BOT_ID_BASE, x: 0, z: 0, y: .9, vx, vz, hull: 1.95, radius: 1.6 }
    const traffic = speed ? [car] : []
    let max = 0
    for (let frame = 0; frame <= Math.ceil((until - from) * 60); frame++) {
      const t = from + frame / 60
      if (braking == null) {
        car.x = cap.x + vx * (t - 9)
        car.z = cap.z + vz * (t - 9)
      } else {
        // Stop beside the working shoulder, wait, then drive back out.
        // Zero braking time is a collision that stops the car in one tick.
        const away = Math.max(7 - t, t - 10, 0)
        const ramp = Math.min(away, braking)
        const velocity = braking ? speed * ramp / braking : away ? speed : 0
        car.x = home.x - 1.5 - velocity * ramp / 2 - speed * (away - ramp)
        car.z = home.z
        car.vx = t < 7 ? velocity : -velocity
      }
      const pose = route.follow(start + t, traffic, 1024)[0]
      if (speed && braking == null && t === 9) expect(Math.hypot(pose.position.x - home.x, pose.position.z - home.z)).toBeGreaterThan(0)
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
    for (const braking of [1.2, 0]) {
      const stop = peak(4, 14, 6, Math.PI / 2, braking)
      expect.soft(stop, `braking for ${braking} s`).toBeLessThanOrEqual(limit)
    }
  } finally { body.dispose() }
})

it('uses elapsed room time for a sudden stop and lets a paused gardener hold her pose', () => {
  function watch(hz: number) {
    const route = planGarden(42, LOOK_MIRE, sites, () => .2, () => -.2)!
    const t = 7 - route.group.phase
    const home = route.at(t, [], 1024).position.clone()
    const car = { id: BOT_ID_BASE, x: home.x - 1.5, z: home.z, y: .9, radius: 1.6 }
    route.follow(t, [], 1024)
    for (let i = 1; i <= hz / 2; i++) route.follow(t + i / hz, [car], 1024)
    const at = t + .5
    const pose = route.follow(at, [car], 1024)[0]
    const position = pose.position.clone()
    // A link query sees the quiet garden and cannot interrupt the sway.
    const quiet = route.at(at, [], 1024).position.clone()
    expect(position).not.toEqual(quiet)
    expect(route.follow(at, [], 1024)[0].position).toEqual(position)
    // First sight after a cut takes the current pose, including a parked car.
    const parked = route.at(t + 4, [car], 1024).position.clone()
    expect(route.follow(t + 4, [car], 1024)[0].position).toEqual(parked)
    return position
  }
  expect(watch(30).distanceTo(watch(60))).toBeLessThan(1e-8)
})
