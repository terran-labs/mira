import { expect, it, onTestFinished } from 'vitest'
import { Group, Vector3, Quaternion } from 'three/webgpu'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { roomSeconds } from '../../src/core/clock'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { ReyPassing, PASS_HEAD_LIMIT, PASS_CHEST_LIMIT } from '../../src/vehicles/rey/passing'
import { reyPassPause, reyPassRange, REY_REST_HEIGHT } from '../../src/vehicles/rey/params'
import { REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z } from '../../src/vehicles/rey/sculptForms'

const rider = (id: string) => ({ id, object: new Group() })

it('keeps the same shoulder and exactly the same steps while a rider circles behind', () => {
  const owner = rider('walker'), buggy = rider('buggy')
  const watch = new ReyPassing(), rigs = [new ReyRig(), new ReyRig()]
  const dt = 1 / 60, speed = 1.45, radius = reyPassRange.value / 3
  let now = 0
  setDayClock(() => now)
  onTestFinished(() => { setDayClock(roomSeconds); for (const rig of rigs) rig.dispose() })
  const forward = new Vector3(0, 0, -1), turn = new Quaternion()
  const yaw = (rig: ReyRig) => {
    forward.set(0, 0, -1).applyQuaternion(rig.head.getWorldQuaternion(turn))
    return Math.atan2(forward.x, -forward.z)
  }
  const chest = (r: ReyRig) => r.torso.rotation.y + r.back.rotation.y + r.chest.rotation.y
  const sole = (leg: ReyRig['leftLeg']) => leg.ankle.localToWorld(new Vector3(0, REY_SCULPT_SOLE_Y, REY_SCULPT_SOLE_Z))
  let sawTurn = false, passes = 0, started = false
  for (let i = 0; i * dt < reyPassPause.value + 2; i++) {
    now = i * dt
    owner.object.position.set(0, REY_REST_HEIGHT, -speed * now)
    const angle = now * Math.PI * 2
    buggy.object.position.copy(owner.object.position).add(new Vector3(Math.sin(angle) * radius, .74, -Math.cos(angle) * radius))
    const passing = watch.update(owner, [owner, buggy], 0, now)
    if (passing && !started) passes++
    started = !!passing
    const [looking, straight] = rigs
    for (const rig of rigs) {
      rig.object.position.copy(owner.object.position)
      rig.update({ dt, reset: i === 0, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
        grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
        passing: rig === looking ? passing : undefined,
        lookAside: out => { out.set(0, .74, -6); return true },
        terrain: (x, z, _, out) => { out.point.set(x, 0, z); out.normal.set(0, 1, 0); return true },
      })
      rig.object.updateMatrixWorld(true)
    }
    const head = yaw(looking)
    sawTurn ||= head > Math.PI / 2
    expect(head).toBeGreaterThanOrEqual(-1e-6)
    expect(head).toBeLessThanOrEqual(PASS_HEAD_LIMIT + 1e-6)
    expect(Math.abs(chest(looking) - chest(straight))).toBeLessThanOrEqual(PASS_CHEST_LIMIT + 1e-6)
    for (const side of ['leftLeg', 'rightLeg'] as const) {
      expect(sole(looking[side]).distanceTo(sole(straight[side]))).toBeLessThan(1e-6)
    }
    expect(looking.footfalls).toBe(straight.footfalls)
  }
  expect(sawTurn).toBe(true)
  expect(passes).toBe(1)
  expect(rigs[0].footfalls).toBeGreaterThan(0)
})

it('agrees across a world seam and ignores a second rider during the quiet interval', () => {
  const observer = rider('rey'), first = rider('one'), next = rider('two')
  const a = new ReyPassing(), b = new ReyPassing()
  const range = reyPassRange.value
  const wrap = range * 10
  observer.object.position.x = wrap * .5 - 1
  first.object.position.set(-wrap * .5 + 1, 0, -1)
  next.object.position.set(observer.object.position.x - 2, 0, -1)
  const group = [first, next]
  for (const watch of [a, b]) watch.update(observer, group, wrap, 100)
  first.object.position.z = 1
  const seen = a.update(observer, group, wrap, 100.15)!
  const late = b.update(observer, group, wrap, 100.21)!
  expect(seen.direction.x).toBeGreaterThan(0)
  expect(seen.direction.equals(late.direction)).toBe(true)
  expect(100.15 - seen.age).toBeCloseTo(100.21 - late.age)
  next.object.position.z = 1
  expect(a.update(observer, group, wrap, 100.3)!.direction.x).toBeGreaterThan(0)
  const later = 101 + reyPassPause.value
  next.object.position.z = -1
  a.update(observer, group, wrap, later)
  next.object.position.z = 1
  expect(a.update(observer, group, wrap, later + .15)!.direction.x).toBeLessThan(0)
})
