import { afterEach, describe, expect, it } from 'vitest'
import { Mesh, type Object3D } from 'three/webgpu'
import { hoverSubMode, hoverSubMorphTime } from '../../shared/previewParams'
import { countStats } from '../../src/dev/vehicleLab/logic'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { LOWWING_SPEC, LOWWING_FORMS } from '../../src/vehicles/hover/lowwing'
import { detailLevel, detailDistances } from '../../src/vehicles/skins/mergeStatic'

const craft: GameHover[] = []
const defaultMode = hoverSubMode.value

function lowwing(enabled: boolean): GameHover {
  hoverSubMode.value = enabled ? 1 : 0
  const model = new GameHover(LOWWING_SPEC)
  craft.push(model)
  return model
}

function visibleNamed(model: GameHover, name: string): Object3D[] {
  const parts: Object3D[] = []
  model.object.traverseVisible(part => { if (part.name === name) parts.push(part) })
  return parts
}

const fittings = ['torpedo-fin-lower', 'torpedo-fin-upper', 'torpedo-thruster', 'torpedo-bowplane']
const visibleFittings = (model: GameHover) => fittings.flatMap(name => visibleNamed(model, name))

afterEach(() => {
  for (const model of craft.splice(0)) model.dispose()
  hoverSubMode.value = defaultMode
})

describe('Lowwing submarine model', () => {
  it.each(LOWWING_FORMS)('keeps the whole craft including visible thrust within budget through a dive', spec => {
    hoverSubMode.value = 1
    const model = new GameHover(spec)
    craft.push(model)
    model.attach()
    for (const step of [0, .12, .20, .05, .13, .5]) {
      model.setSubMode(true, .23, hoverSubMorphTime.value * step)
      model.update(0, 1, false, true, 1 / 60)
      for (const level of [0, 1, 2] as const) {
        model.setLevel(level)
        const { triangles, drawCalls } = countStats(model.object)
        expect(triangles).toBeGreaterThan(0)
        expect(triangles).toBeLessThanOrEqual([12000, 2500, 500][level])
        expect(drawCalls).toBeLessThanOrEqual([10, 3, 1][level])
        expect(model.plume.beyond.geometry).toBe(model.plume.mesh.geometry)
        if (step === 0) expect(model.plume.mesh.visible).toBe(level < 2)
      }
    }
    model.setLevel(0)
    expect(model.plume.mesh.visible).toBe(false)
    model.setSubMode(false, 0, hoverSubMorphTime.value)
    model.update(0, 1, false, true)
    expect(model.plume.mesh.visible).toBe(true)
    model.update(0, 0, false, false)
    model.setLevel(1)
    expect(model.plume.mesh.visible).toBe(false)
  })

  it('keeps the stock geometry when the capability is disabled', () => {
    const stock = lowwing(false)
    stock.setSubMode(true, 1, 10)
    expect(visibleFittings(stock)).toHaveLength(0)
    expect(visibleNamed(stock, 'wing-R')).toHaveLength(0)
    expect(visibleNamed(stock, 'Merged static surfaces')).not.toHaveLength(0)
  })

  it('deploys on a cached craft after the world enables submarine mode', () => {
    const model = lowwing(false), duration = hoverSubMorphTime.value
    hoverSubMode.value = 1
    model.setSubMode(true, 0, duration)
    expect(visibleFittings(model)).toHaveLength(6)
    hoverSubMode.value = 0
    model.setSubMode(true, 0, duration)
    expect(visibleFittings(model)).toHaveLength(0)
    expect(visibleNamed(model, 'wing-R')).toHaveLength(0)
  })

  it('deploys, reverses from an intermediate pose and restores the stock silhouette', () => {
    const model = lowwing(true), duration = hoverSubMorphTime.value
    const wing = model.object.getObjectByName('wing-R')!
    const pads = model.object.getObjectByName('lift-FR')!
    expect(wing.rotation.y).toBe(0)
    expect(pads.position.y).toBe(0)
    expect(visibleFittings(model)).toHaveLength(0)

    model.setSubMode(true, .7, duration * .6)
    const sweep = Math.abs(wing.rotation.y)
    expect(sweep).toBeGreaterThan(0)
    expect(pads.position.y).toBeGreaterThan(0)
    expect(visibleFittings(model)).toHaveLength(6)
    model.setSubMode(false, 0, duration * .1)
    expect(Math.abs(wing.rotation.y)).toBeLessThan(sweep)
    model.setSubMode(false, 0, duration)
    expect(wing.rotation.y).toBeCloseTo(0)
    expect(pads.position.y).toBe(0)
    expect(visibleFittings(model)).toHaveLength(0)
  })

  it('keeps nearby craft independent, including after a detail switch', () => {
    const active = lowwing(true), idle = lowwing(true)
    active.setSubMode(true, Number.NaN, hoverSubMorphTime.value)
    for (const level of [0, 1] as const) {
      active.setLevel(level)
      idle.setLevel(level)
      expect(visibleFittings(active)).toHaveLength(6)
      expect(visibleFittings(idle)).toHaveLength(0)
      active.object.updateMatrixWorld(true)
      for (const part of visibleFittings(active)) expect(part.matrixWorld.elements.every(Number.isFinite)).toBe(true)
    }
    active.resetMotion()
    expect(visibleFittings(active)).toHaveLength(0)
  })

  it('drives the paired rotors in opposite directions only while deployed', () => {
    const model = lowwing(true)
    model.setSubMode(true, 0, hoverSubMorphTime.value)
    const fore: Object3D[] = [], aft: Object3D[] = []
    model.object.traverseVisible(part => {
      if (part.userData.torpedoRotor === 'fore') fore.push(part)
      if (part.userData.torpedoRotor === 'aft') aft.push(part)
    })
    model.update(0, 1, false, true, 1 / 60)
    expect(fore).toHaveLength(2)
    expect(aft).toHaveLength(2)
    // Each side's spin in its own frame: the right side is the left mirrored, so its turn about z
    // reads the other way (Torpedo.ts mirrorX).
    const turn = (rotor: Object3D) => rotor.rotation.z * Math.sign(rotor.parent!.position.x)
    expect(fore.every(rotor => turn(rotor) > 0)).toBe(true)
    expect(aft.every(rotor => turn(rotor) < 0)).toBe(true)
    model.setSubMode(false, 0, hoverSubMorphTime.value)
    const angle = fore[0].rotation.z
    model.update(0, 1, false, true, 1 / 60)
    expect(fore[0].rotation.z).toBe(angle)
  })

  it('keeps the deployed silhouette in one draw as a remote craft recedes', () => {
    const model = lowwing(true), duration = hoverSubMorphTime.value
    model.setSubMode(true, 0, duration)
    expect(visibleFittings(model)).toHaveLength(6)
    const { far } = detailDistances()
    model.setLevel(detailLevel(far * 2, true, model.detail))
    const silhouette = visibleNamed(model, 'torpedo-silhouette')[0]
    expect(silhouette).toBeInstanceOf(Mesh)
    expect(silhouette.parent?.children).toHaveLength(1)
    model.setSubMode(false, 0, duration)
    expect(visibleNamed(model, 'torpedo-silhouette')).toHaveLength(0)
    model.setSubMode(true, 0, duration)
    expect(visibleNamed(model, 'torpedo-silhouette')[0]).toBe(silhouette)
  })

  it('exposes stowed fittings for the covered draw and restores visibility on failure', () => {
    const model = lowwing(false)
    expect(() => model.drawCoveredSub(() => {
      expect(visibleFittings(model)).toHaveLength(6)
      model.setLevel(1)
      expect(visibleFittings(model)).toHaveLength(6)
      throw new Error('covered draw failed')
    })).toThrow('covered draw failed')
    expect(visibleFittings(model)).toHaveLength(0)
  })

  it('warms the real deployed transforms and restores an in-progress morph', () => {
    const model = lowwing(true), duration = hoverSubMorphTime.value
    const sample = (model: GameHover) => {
      model.object.updateMatrixWorld(true)
      return visibleFittings(model).map(part => part.matrixWorld.toArray())
    }
    model.setSubMode(true, .6, duration * .6)
    const intermediate = sample(model)
    const reference = lowwing(true)
    reference.setSubMode(true, 0, duration)
    const deployed = sample(reference)
    model.drawCoveredSub(() => expect(sample(model)).toEqual(deployed))
    expect(sample(model)).toEqual(intermediate)
  })

  it('submits only the deployed body in the priority covered draw', () => {
    const model = lowwing(false)
    const visibleGroups = () => model.object.children.filter(part => part.visible && part.type === 'Group')
    const stock = visibleGroups()
    expect(stock).toHaveLength(1)
    model.drawCoveredSub(() => {
      expect(visibleGroups()).toHaveLength(1)
      expect(visibleGroups()[0]).not.toBe(stock[0])
      expect(visibleFittings(model)).toHaveLength(6)
    }, true)
    expect(visibleGroups()).toEqual(stock)
  })
})
