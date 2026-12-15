import { afterEach, beforeAll, beforeEach, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { jetLiquidFloat } from '../../shared/jetLiquidParams'
import { jetSubMode } from '../../shared/jetSubParams'
import { hoverSubMode } from '../../shared/previewParams'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Jet } from '../../src/vehicles/Jet'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { waterSinking } from '../../src/vehicles/buoyancy'
import { submergedThrusters } from '../../src/vehicles/thrusterOutlets'
import { skipAngle } from '../../src/vehicles/skip'
import { skipLaunch } from './waterSkipScenarios'
import { harness } from './harness'

beforeAll(initPhysics)
const sea = 100
const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

function drive(Craft: typeof Jet | typeof Hovercraft, height = sea / 2, liquid: 'water' | 'lava' = 'water') {
  const h = harness()
  h.terrain.liquidKindAt = () => liquid
  h.terrain.liquidHeightAt = () => sea
  const target = new EventTarget()
  const input = new Input(target as Window)
  Object.assign(h.game, { input })
  const craft = new Craft(h.game, h.terrain, new Vector3(0, height, 0))
  cleanups.push(() => { craft.dispose(); h.world.free() })
  craft.isLocal = true
  let tick = 0
  function key(code: string, down: boolean) {
    const event = Object.assign(new Event(down ? 'keydown' : 'keyup'), { code })
    Object.defineProperty(event, 'timeStamp', { value: tick * FIXED_DT * 1000 })
    target.dispatchEvent(event)
  }
  function step(frames = 1) {
    for (let i = 0; i < frames; i++) {
      // Shell.update routes trim keys only after the hovercraft deploys its submarine.
      input.hoverSubTrim = craft instanceof Hovercraft && craft.wingsOpen && !craft.zorbed
      input.poll()
      h.step(craft)
      tick++
    }
  }
  if (craft instanceof Hovercraft) {
    step() // The initial fixed step synchronizes the vehicle to the current Space toggle.
    key('Space', true)
    step()
    key('Space', false)
    expect(craft.wingsOpen).toBe(true)
  }
  return { craft, body: craft.body, key, step }
}

// Compare the complete rigid-body state while driving straight, carving, changing
// depth, braking and reversing.
function trajectory(rig: ReturnType<typeof drive>) {
  const states: number[] = []
  for (const keys of [['KeyW'], ['KeyW', 'KeyD'], ['KeyW', 'KeyE'], ['KeyQ', 'KeyA'], ['ShiftLeft'], ['KeyS']]) {
    for (const key of keys) rig.key(key, true)
    for (let frame = 0; frame < 20; frame++) {
      rig.step()
      const p = rig.body.translation(), q = rig.body.rotation(), v = rig.body.linvel(), w = rig.body.angvel()
      states.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z)
    }
    for (const key of keys) rig.key(key, false)
  }
  expect(states.every(Number.isFinite)).toBe(true)
  return states
}

beforeEach(() => {
  const previous = [hoverSubMode.value, waterSinking.value] as const
  const previousJetMode = jetSubMode.value
  const previousJetFloat = jetLiquidFloat.value
  cleanups.push(() => {
    hoverSubMode.value = previous[0]
    waterSinking.value = previous[1]
    jetSubMode.value = previousJetMode
    jetLiquidFloat.value = previousJetFloat
  })
  hoverSubMode.value = 1
  waterSinking.value = true
  // Graduated #632 default (jet.liquidFloat = 1, tested in jet-liquid.test.ts) supersedes submarine hover;
  // opt out here to cover the legacy jet.subMode slider path.
  jetLiquidFloat.value = 0
  jetSubMode.value = 1
})

it('holds a local unpowered jet at its starting depth for thirty seconds', () => {
  const rig = drive(Jet)
  const y = rig.body.translation().y
  let drift = 0
  for (let frame = 0; frame < Math.round(30 / FIXED_DT); frame++) {
    rig.step()
    drift = Math.max(drift, Math.abs(rig.body.translation().y - y))
  }
  expect(drift).toBeLessThan(.05)
})

it('dives from the waterline on Q and breaches on E', () => {
  const rig = drive(Jet, sea + .1)
  rig.key('KeyQ', true)
  for (let i = 0; i < 3 / FIXED_DT && rig.body.translation().y > sea - 1; i++) rig.step()
  expect(rig.body.translation().y).toBeLessThanOrEqual(sea - 1)
  rig.key('KeyQ', false)
  rig.key('KeyE', true)
  for (let i = 0; i < 8 / FIXED_DT && rig.body.translation().y <= sea; i++) rig.step()
  expect(rig.body.translation().y).toBeGreaterThan(sea)
  expect(rig.body.linvel().y).toBeGreaterThan(0)
})

it('lets both craft drive forward, reverse, turn both ways and change depth, with the hovercraft faster at the top', () => {
  function response(Craft: typeof Jet | typeof Hovercraft, key: string) {
    const rig = drive(Craft)
    rig.key(key, true)
    rig.step(Math.round(1 / FIXED_DT))
    const v = rig.body.linvel()
    if (key === 'KeyE') return v.y
    if (key === 'KeyQ') return -v.y
    if (key === 'KeyA') return rig.body.angvel().y
    if (key === 'KeyD') return -rig.body.angvel().y
    return key === 'KeyW' ? -v.z : v.z
  }
  for (const key of ['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyE', 'KeyQ']) {
    // In its first second the hovercraft's drive spools and its tanks fill (#716), so how quickly
    // each answers is tuning, not a fault: both must answer.
    const jet = response(Jet, key), hover = response(Hovercraft, key)
    expect(jet, key).toBeGreaterThan(0)
    expect(hover, key).toBeGreaterThan(0)
  }
  const speed = (Craft: typeof Jet | typeof Hovercraft) => {
    const rig = drive(Craft)
    rig.key('KeyW', true)
    rig.step(Math.round(12 / FIXED_DT))
    return -rig.body.linvel().z
  }
  expect(speed(Hovercraft)).toBeGreaterThan(speed(Jet))
})

it('steers a moving jet to either side while keeping its simulated state finite', () => {
  for (const [key, direction] of [['KeyA', -1], ['KeyD', 1]] as const) {
    const rig = drive(Jet)
    rig.key('KeyW', true)
    rig.step(50)
    rig.key(key, true)
    rig.step(50)
    expect(rig.body.linvel().x * direction).toBeGreaterThan(0)
    rig.key(key, false)
    rig.key('KeyW', false)
    trajectory(rig)
  }
})

it('slows the submerged jet more with Shift than by simply releasing W', () => {
  function stoppingDistance(brake: boolean) {
    const rig = drive(Jet)
    rig.key('KeyW', true)
    rig.step(100)
    rig.key('KeyW', false)
    if (brake) rig.key('ShiftLeft', true)
    const start = rig.body.translation().z
    rig.step(50)
    return start - rig.body.translation().z
  }
  const braked = stoppingDistance(true)
  expect(braked).toBeGreaterThan(0)
  expect(braked).toBeLessThan(stoppingDistance(false))
})

it.each(['hovercraft', 'lava', 'flight', 'sinking disabled'] as const)(
  'preserves the full %s trajectory with the jet feature on or off', scenario => {
    function run(enabled: number) {
      jetSubMode.value = enabled
      waterSinking.value = scenario !== 'sinking disabled'
      const rig = drive(scenario === 'hovercraft' ? Hovercraft : Jet, sea / 2, scenario === 'lava' ? 'lava' : 'water')
      if (scenario === 'flight') rig.key('Space', true)
      return trajectory(rig)
    }
    expect(run(1)).toEqual(run(0))
  },
)

it.each([
  { action: 'neutral', key: '', lit: false },
  { action: 'forward', key: 'KeyW', lit: false },
  { action: 'reverse', key: 'KeyS', lit: false },
  { action: 'steering', key: 'KeyA', lit: true },
  { action: 'changing depth', key: 'KeyQ', lit: true },
  { action: 'righting a pitched hull', key: '', lit: true },
])('shows the correct submerged outlets during $action', ({ action, key, lit }) => {
  const rig = drive(Jet)
  const jet = rig.craft as Jet
  if (action === 'righting a pitched hull') {
    rig.body.setRotation(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), .25), true)
  }
  if (key) rig.key(key, true)

  const plume = jet.object.getObjectByName('jet-plume')!.userData.plume
  let bellyActive = false
  for (let frame = 0; frame < 25; frame++) {
    rig.step()
    jet.update(FIXED_DT, 1)
    expect(jet.tailFoldAmount).toBe(1)
    expect(plume.y).toBe(0) // Rear plume strength as sent to the material.
    if (!lit) expect(plume.w).toBe(0) // Belly plume strength.
    for (const source of submergedThrusters) {
      source.forEachOutlet((_x, _y, _z, _dx, dy, _dz, _reach, power) => {
        if (power > 0) {
          // At these small attitudes the belly outlets point down; the rear nozzles point aft.
          expect(dy).toBeLessThan(-.5)
          bellyActive = true
        }
      })
    }
  }
  if (key === 'KeyW' || key === 'KeyS') {
    expect(rig.body.linvel().z * (key === 'KeyW' ? -1 : 1)).toBeGreaterThan(0)
    const q = rig.body.rotation()
    expect(1 - 2 * (q.x * q.x + q.z * q.z)).toBeCloseTo(1, 5)
  }
  expect(bellyActive).toBe(lit)
})

it('retains the jet’s shallow high-speed skip with submarine hover enabled', () => {
  const run = skipLaunch('jet', planing => 3 * planing, skipAngle.value / 3)
  try {
    for (let i = 0; i < 3 / FIXED_DT && !run.v.liquidState.skipping; i++) run.step()
    expect(run.v.liquidState.skipping).toBeGreaterThan(0)
    expect(run.trace.every(frame => frame.finite)).toBe(true)
  } finally { run.dispose() }
})
