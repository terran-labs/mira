import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Jet } from '../../src/vehicles/Jet'
import { Tank } from '../../src/vehicles/Tank'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { harness } from './harness'

import { hoverSubMode } from '../../shared/previewParams'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { createVehicleSwapper } from '../../src/vehicles/swap'

beforeAll(initPhysics)

function keyboard() {
  const target = new EventTarget()
  const input = new Input(target as Window)
  const tap = (code: string) => {
    for (const type of ['keydown', 'keyup']) target.dispatchEvent(Object.assign(new Event(type), { code }))
  }
  return { input, tap }
}

it.each([
  ['jet hover', Jet], ['jet flight', Jet], ['buggy', MiraBuggy], ['buggy wings', MiraBuggy],
  ['Lowwing surface', Hovercraft], ['Lowwing sub', Hovercraft], ['tank', Tank],
] as const)('%s responds physically to full and idle with the controls released', (mode, Vehicle) => {
  const sub = mode === 'Lowwing sub'
  const previousSub = hoverSubMode.value
  const drive = (code: string) => {
    const h = harness()
    const { input, tap } = keyboard()
    Object.assign(h.game, { input })
    if (sub) {
      h.terrain.liquidKindAt = () => 'water'
      h.terrain.liquidHeightAt = () => 12
    }
    const airborne = Vehicle === Jet || mode === 'buggy wings'
    const v = new Vehicle(h.game, h.terrain, new Vector3(0, sub ? 10 : airborne ? 100 : 2, 0))
    const step = (frames: number) => {
      for (let i = 0; i < frames; i++) { input.poll(); h.step(v) }
    }
    try {
      step(airborne || sub ? 1 : 60)
      if (sub || mode === 'jet flight' || mode === 'buggy wings') {
        if (airborne) v.body.setLinvel({ x: 0, y: 0, z: -25 }, true)
        input.pressSpecial()
        step(2)
        expect(v.wingsOpen).toBe(true)
        input.hoverSubTrim = sub
      }
      tap(code); tap(code)
      step(35)
      expect(v.throttleLatchState).toBe(code === 'KeyE' ? 1 : 0)
      if (sub) expect(v.input.z).toBe(0)
      if (mode === 'jet hover') return v.body.linvel().y
      if (mode === 'buggy wings') return Math.abs(v.body.rotation().x)
      return -v.body.linvel().z
    } finally { v.dispose(); h.world.free() }
  }
  try {
    if (sub) hoverSubMode.value = 1
    const full = drive('KeyE'), idle = drive('KeyQ')
    expect(full).toBeGreaterThan(idle)
    if (mode === 'jet hover') { expect(idle).toBeLessThan(0); expect(full).toBeGreaterThan(0) }
  } finally { if (sub) hoverSubMode.value = previousSub }
})

it('discards a double tap queued before a vehicle switch', () => {
  const h = harness()
  const { input, tap } = keyboard()
  Object.assign(h.game, { input, add: () => {}, remove: () => {} })
  const first = new Jet(h.game, h.terrain, new Vector3(0, 100, 0))
  const slot = new PlayerSlot(first)
  const swapper = createVehicleSwapper(h.game, h.terrain, slot, () => () => {})
  try {
    tap('KeyE'); tap('KeyE'); input.poll(); h.step(first)
    expect(first.throttleLatchState).toBe(1)
    tap('KeyQ'); tap('KeyQ')
    const next = swapper.swap('hovercraft')
    expect(next.input.z).toBe(0)
    input.poll(); h.step(next)
    expect(next.throttleLatchState).toBeNull()
    expect(next.input.y).toBe(0)
  } finally { swapper.dispose(); slot.current.dispose(); h.world.free() }
})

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
    cruise()
    const analog = v.kind === 'jet' ? 'z' : 'y'
    raw.external[analog] = .35; step()
    expect(v.throttleLatchState).toBeNull(); expect(v.input[analog]).toBeCloseTo(.35)
    raw.external[analog] = 0; step()
    if (v.kind !== 'jet') {
      cruise(); key('KeyS','keydown'); step()
      expect(v.input.y).toBe(-1); expect(v.throttleLatchState).toBeNull()
      key('KeyS','keyup')
    }
    for (const flag of ['typing','suspended'] as const) {
      cruise(); raw[flag] = true; step(); expect(v.throttleLatchState).toBeNull(); raw[flag] = false
    }
    for (const flag of ['typing', 'suspended', 'throttleBlocked'] as const) {
      cruise()
      raw[flag] = true; tap('KeyE'); tap('KeyE'); raw[flag] = false
      step(); expect(v.throttleLatchState).toBeNull()
    }
    cruise(); raw.requestFlip(); step(); expect(v.throttleLatchState).toBeNull()
    cruise(); tap('ShiftLeft'); step(); expect(v.throttleLatchState).toBeNull()
    cruise(); raw.toggleZorb(); step(); expect(v.throttleLatchState).toBeNull()
    raw.toggleZorb(); raw.state.special = special
    cruise(); v.object.userData.autopilot = true; step(); expect(v.throttleLatchState).toBeNull()
  } finally { v.dispose(); h.world.free() }
})
