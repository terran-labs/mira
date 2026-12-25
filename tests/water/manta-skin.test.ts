import { expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { instanceSkinOf } from '../../src/world/creatures/instanceSkin'
import { AbyssalFauna, MANTA_CAPACITY } from '../../src/world/water/AbyssalFauna'
import { validateShaderMesh } from '../lib/shaderScope'

function sea() {
  return new AbyssalFauna(new T.Scene(), { heightAt: () => -48, liquidLevelAt: () => 0 }, new T.PerspectiveCamera())
}

it('fits both graphics paths and keeps every vertex attached to the same rig at the detail change', () => {
  const fauna = sea()
  try {
    const skin = instanceSkinOf(fauna.mantas)!
    expect(skin).toBe(instanceSkinOf(fauna.distantMantas))
    for (const mesh of [fauna.mantas, fauna.distantMantas]) {
      expect(validateShaderMesh(mesh)).toEqual([])
      const g = mesh.geometry
      expect(g.index!.count / 3).toBeLessThanOrEqual(mesh === fauna.mantas ? 3000 : 192)
      const { position, skinIndex, skinWeight, normal } = g.attributes
      const point = new T.Vector3()
      let valid = true
      for (let i = 0; i < position.count; i++) {
        const sum = skinWeight.getX(i) + skinWeight.getY(i) + skinWeight.getZ(i) + skinWeight.getW(i)
        const n = point.set(normal.getX(i), normal.getY(i), normal.getZ(i)).length()
        valid &&= Math.abs(sum - 1) < 1e-5 && Math.abs(n - 1) < 1e-5
        for (let j = 0; j < 4; j++) valid &&= !!skin.bones[skinIndex.getComponent(i, j)]
      }
      expect(valid).toBe(true)
    }
  } finally { fauna.dispose() }
})

it('never loses or duplicates a swimmer when more than three approach the camera', () => {
  const fauna = sea()
  try {
    const f = fauna.field
    vi.spyOn(f, 'step').mockImplementation(() => {
      f.mantaCount = MANTA_CAPACITY
      for (let i = 0; i < MANTA_CAPACITY; i++) {
        f.mantaAt.set([MANTA_CAPACITY - i, -4, 0, 2], i * 4)
        f.mantaPose.set([0, 0, i / MANTA_CAPACITY, 0], i * 4)
      }
    })
    fauna.update(.016, [])
    expect(fauna.mantas.geometry.instanceCount).toBe(3)
    const places: number[] = []
    for (const m of [fauna.mantas, fauna.distantMantas]) {
      const { faunaAt, mantaStroke } = m.geometry.attributes
      for (let i = 0; i < m.geometry.instanceCount; i++) {
        const x = faunaAt.getX(i)
        places.push(x)
        expect(x <= 3).toBe(m === fauna.mantas)
        expect(mantaStroke.getX(i)).toBe(MANTA_CAPACITY - x)
      }
    }
    expect(places.length).toBe(MANTA_CAPACITY)
    expect(new Set(places).size).toBe(MANTA_CAPACITY)
  } finally { fauna.dispose() }
})

it('freezes the wing and glow while paused and recovers the same pose after a seek', () => {
  const fauna = sea()
  try {
    const g = fauna.mantas.geometry, skin = instanceSkinOf(fauna.mantas)!
    const point = () => skin.place(0, g, 0, new T.Vector3())
    const sample = (t: number) => fauna.stageManta(t, [.16, .82, 1])
    sample(1)
    const first = point(), light = g.getAttribute('mantaStroke').getZ(0)
    fauna.update(0, [])
    expect(point()).toEqual(first)
    expect(g.getAttribute('mantaStroke').getZ(0)).toBe(light)
    sample(2)
    expect(point().distanceTo(first)).toBeGreaterThan(.01)
    sample(1)
    expect(point()).toEqual(first)
  } finally { fauna.dispose() }
})
