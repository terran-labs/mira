import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, spindrift } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { Spindrift } from '../../src/world/weather/Spindrift'

const original = spindrift.value
afterEach(() => { params.set(spindrift.def.id, original) })

function fixture() {
  const game = { scene: new T.Scene(), camera: new T.PerspectiveCamera() }
  const ground = {
    lookIndex: () => LOOK_GLACIAL as number,
    surfaceAt: (): 'grass' | 'snow' => 'grass',
    heightAt: (x: number, z: number) => 7 + .17 * x - .12 * z,
    liquidHeightAt: () => -Infinity,
  }
  const system = new Spindrift(game, ground, {
    sunColor: new T.Color(), lightDirection: new T.Vector3(0, 1, 0), horizonColor: new T.Color(),
  })
  const move = (x: number, z: number) => {
    game.camera.position.set(x, ground.heightAt(x, z) + 3, z)
    system.update(1)
  }
  return { game, ground, system, move }
}

describe('blowing snow (#1291)', () => {
  it('keeps low presets clear, uses fewer crystals on phones and stays within two draws', () => {
    const { game, system, move } = fixture()
    const id = spindrift.def.id
    for (const profile of ['desktop', 'mobile'] as const) {
      for (const level of [0, 1] as const) expect(presetFor(level, profile)[id]).toBe(0)
    }
    const counts = []
    for (const [profile, level] of [['desktop', 3], ['mobile', 3], ['mobile', 2]] as const) {
      params.set(id, presetFor(level, profile)[id])
      move(0, 0)
      expect(game.scene.children.filter(o => o.visible)).toHaveLength(2)
      expect(system.ribbons.material.forceSinglePass).toBe(true)
      for (const mesh of system.precompileMeshes()) expect(waterSortOf(mesh)).toBe('tracked')
      counts.push((system.motes.geometry as T.InstancedBufferGeometry).instanceCount)
    }
    for (const phone of counts.slice(1)) {
      expect(phone).toBeGreaterThan(0)
      expect(phone).toBeLessThan(counts[0])
    }
    params.set(id, 0)
    move(0, 0)
    expect([...system.precompileMeshes()]).toHaveLength(0)
    expect(game.scene.children.some(o => o.visible)).toBe(false)
    system.dispose()
    expect(game.scene.children).toHaveLength(0)
  })

  it('resamples a ridge after a camera jump and keeps snow out of meadows and underwater', () => {
    params.set(spindrift.def.id, 2)
    const { ground, system, move } = fixture()
    move(0, 0)
    move(-500, 100)
    const points = system.ribbons.geometry.getAttribute('position')
    for (let i = 0; i < points.count; i++) {
      expect(points.getX(i)).toBeLessThan(-400)
      expect(points.getY(i)).toBeCloseTo(ground.heightAt(points.getX(i), points.getZ(i)), 3)
    }
    ground.lookIndex = () => LOOK_ALPINE
    move(0, 0)
    expect(system.motes.visible || system.ribbons.visible).toBe(false)
    ground.surfaceAt = () => 'snow'
    move(0, 0)
    expect(system.motes.visible && system.ribbons.visible).toBe(true)
    ground.liquidHeightAt = () => 50
    move(0, 0)
    expect(system.motes.visible || system.ribbons.visible).toBe(false)
    system.dispose()
  })
})
