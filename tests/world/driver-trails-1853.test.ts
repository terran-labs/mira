import { expect, it, vi } from 'vitest'
import { AdditiveBlending, Scene } from 'three/webgpu'
import { TRAIL_BUCKET_MS, TRAIL_DAY } from '../../shared/driverTrails'
import { driverTrailReach, driverTrails, params } from '../../shared/params'
import { DriverTrails, trailGeometry } from '../../src/world/DriverTrails'
import { waterSortOf } from '../../src/world/water/acrossSurface'

const path = { bucket: 12, xz: [0, 0, 8, 0, 16, 0] }
const eye = { x: 0, z: 0 }
const ground = { heightAt: (x: number, z: number) => x * .1 + z,
  liquidLevelAt: (x: number) => x >= 4 && x <= 6 ? 10 : -Infinity }

it('drapes both edges on dry ground without bridging a stream or a missing row', () => {
  const g = trailGeometry([path], { ...ground, heightAt: (x, z) => x === 10 ? NaN : ground.heightAt(x, z) }, eye, 12)
  const pos = g.getAttribute('position')
  expect(pos.count).toBeGreaterThan(3)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    expect(Number.isFinite(y)).toBe(true)
    expect(y).toBeGreaterThan(ground.heightAt(x, z))
    expect(y).toBeGreaterThan(ground.liquidLevelAt(x))
  }
  const idx = g.index!
  for (let i = 0; i < idx.count; i += 3) {
    const xs = [0, 1, 2].map(k => pos.getX(idx.getX(i + k)))
    for (const gap of [5, 10]) expect(Math.min(...xs) < gap && Math.max(...xs) > gap).toBe(false)
  }
  g.dispose()
})

it('warms one mesh with additive air, follows Settings, expires and releases it', () => {
  let now = path.bucket * TRAIL_BUCKET_MS
  const scene = new Scene()
  const system = new DriverTrails(scene, ground, eye, () => now, false)
  const [mesh] = [...system.precompileMeshes()]
  const old = driverTrails.value, reach = driverTrailReach.value
  try {
    expect(driverTrails.def.scope).toBe('client')
    expect(driverTrails.def.default).toBe(true)
    expect([...system.precompileQualityMeshes()]).toEqual([mesh])
    expect(waterSortOf(mesh)).toBe('tracked')
    expect(mesh.material).toMatchObject({ blending: AdditiveBlending, fog: false, depthTest: true, depthWrite: false })
    system.receive(undefined)
    system.update()
    expect(mesh.visible).toBe(false)
    system.receive([path, path])
    params.set(driverTrailReach.def.id, driverTrailReach.def.default)
    params.set(driverTrails.def.id, true)
    system.update()
    expect(scene.children).toHaveLength(1)
    expect(mesh.visible).toBe(true)
    const release = vi.spyOn(mesh.geometry, 'dispose')
    params.set(driverTrails.def.id, false)
    system.update()
    expect(mesh.visible).toBe(false)
    params.set(driverTrails.def.id, true)
    system.update()
    expect(mesh.visible).toBe(true)
    now += TRAIL_DAY * TRAIL_BUCKET_MS
    system.update()
    expect(mesh.visible).toBe(false)
    expect(release).toHaveBeenCalledOnce()
  } finally {
    params.set(driverTrails.def.id, old)
    params.set(driverTrailReach.def.id, reach)
    system.dispose()
  }
  expect(waterSortOf(mesh)).toBeNull()
  expect(scene.children).toHaveLength(0)
})

it('keeps filming clean even with a populated room', () => {
  const system = new DriverTrails(new Scene(), ground, eye, () => 12 * TRAIL_BUCKET_MS, true)
  system.receive([path])
  system.update()
  expect([...system.precompileMeshes()][0].visible).toBe(false)
  system.dispose()
})
