import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Color, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { Input } from '../../src/core/Input'
import { initPhysics } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { landmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { clearSanctuary } from '../../src/world/terrain/sanctuaryVisit'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  landmarkResonance.active = false
  clearSanctuary()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function courtyard(effect: number, kind: VehicleKind) {
  const h = harness()
  Object.assign(h.game, { input: new Input(new EventTarget() as unknown as Window) })
  const v = createVehicle(h.game, h.terrain, kind, new Vector3(0, 1.5, 0))
  params.set('world.monumentPhenomena', 1)
  params.set('monument.phenomenaDelay', 0.25)
  params.set('monument.phenomenaSelector', effect)
  Object.assign(landmarkResonance, { active: true, x: 0, y: 4, z: 0, radius: 25 })
  return { h, v }
}

describe('a vehicle in the sanctuary', () => {
  it.each(['buggy', 'hovercraft', 'jet'] as const)('lifts the %s under physics', kind => {
    const { h, v } = courtyard(0, kind)
    const moved = vi.spyOn(v.body, 'setTranslation')
    h.step(v, 200)
    const p = v.body.translation()
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
    expect(p.y).toBeGreaterThan(2)
    expect(moved).not.toHaveBeenCalled()
  })

  it('retains custom paint while cycling the visible paint and restores it on exit', () => {
    const { h, v } = courtyard(1, 'buggy')
    v.setColors('#901234', '#987654')
    h.step(v, 80)
    expect(v.colors.body).toBe('#901234')
    const paint = v.object.userData.vehicleColors
    expect(paint.body.getHexString()).not.toBe('901234')
    landmarkResonance.active = false
    h.step(v, 100)
    expect(paint.body.getHexString()).toBe('901234')
    expect(v.colors.accent).toBe('#987654')
    expect(paint.accent.getHexString()).toBe(new Color(v.energyTint()).getHexString())
  })

  it('lifts a Zorb without moving its body directly', () => {
    const { h, v } = courtyard(0, 'buggy')
    h.game.input.state.zorb = true
    const moved = vi.spyOn(v.body, 'setTranslation')
    h.step(v, 200)
    expect(v.zorbed).toBe(true)
    expect(v.body.translation().y).toBeGreaterThan(2)
    expect(moved).not.toHaveBeenCalled()
  })
})
