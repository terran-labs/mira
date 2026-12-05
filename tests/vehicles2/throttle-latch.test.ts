import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Jet } from '../../src/vehicles/Jet'
import { Tank } from '../../src/vehicles/Tank'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

beforeAll(initPhysics)
it.each([
  ['jet hover', Jet, false], ['jet flight', Jet, true],
  ['buggy ground', MiraBuggy, false], ['buggy wings', MiraBuggy, true],
  ['hovercraft', Hovercraft, false], ['tank', Tank, false],
] as const)('%s consumes throttle gestures and cancels on handoff', (_, Vehicle, special) => {
  const h = harness()
  const target = new EventTarget()
  const raw = new Input(target as Window)
  Object.assign(h.game, {input: raw})
  const v = new Vehicle(h.game, h.terrain, new Vector3(0, 100, 0))
  raw.state.special = special
  const key = (code: string, type: string) => target.dispatchEvent(Object.assign(new Event(type), {code}))
  const tap = (code: string) => { key(code, 'keydown'); key(code, 'keyup') }
  const step = () => { raw.poll(); h.step(v) }
  try {
    for (const code of ['KeyE','KeyQ','KeyR','KeyF']) {
      const up = code === 'KeyE' || code === 'KeyR'
      tap(code); tap(code); step()
      expect(v.throttleLatchState).toBe(Number(up))
      expect(v.input.w).toBe(0)
      expect(v.kind === 'jet' ? v.input.z : v.input.y).toBe(up ? 1 : v.kind === 'jet' && !special ? -1 : 0)
      tap(up ? 'KeyQ' : 'KeyE'); step()
      expect(v.throttleLatchState).toBeNull()
      raw.releaseAll(); raw.state.special = special; step()
    }
    const cruise = () => { tap('KeyE'); tap('KeyE'); step(); expect(v.throttleLatchState).toBe(1) }
    if (v.kind !== 'jet') {
      cruise(); key('KeyS','keydown'); step()
      expect(v.input.y).toBe(-1); expect(v.throttleLatchState).toBeNull()
      key('KeyS','keyup')
    }
    for (const flag of ['typing','suspended'] as const) {
      cruise(); raw[flag] = true; step(); expect(v.throttleLatchState).toBeNull(); raw[flag] = false
    }
    cruise(); raw.toggleZorb(); step(); expect(v.throttleLatchState).toBeNull()
    raw.toggleZorb(); raw.state.special = special
    cruise(); v.object.userData.autopilot = true; step(); expect(v.throttleLatchState).toBeNull()
  } finally { v.dispose(); h.world.free() }
})
