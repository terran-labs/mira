/**
 * Physical headlamps (#304, src/vehicles/effects/headlampOptics.ts). Bugs these catch:
 *   - a room that does not know the headlamp setting;
 *   - a lamp floating off its body, or a beam that no longer leaves the lens a player sees;
 *   - a faceted or inside-out lamp, or a non-finite vertex;
 *   - glare showing through the vehicle from behind or from the seat, or a dark lamp glowing;
 *   - a submerged lamp's glare drawn over the water instead of through it;
 *   - lamps left in the scene, or still tracked against the water, after the world goes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { positionLocal } from 'three/tsl'
import { headlightFadeIn, headlightFadeOut } from '../../src/vehicles/effects/headlights'
import { defaultForChannel, params } from '../../shared/params'
import { headlampOptics } from '../../shared/previewParams'
import { buggyBody } from '../../src/vehicles/buggygen/body'
import { buildParts } from '../../src/vehicles/buggygen/parts'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { jetScale } from '../../src/vehicles/jetgen/size'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { REST_HEIGHT } from '../../src/vehicles/Vehicle'
import { JET_RIBBON_POSE, LAMP_POSES, lampAxis, lampPoseFor } from '../../src/vehicles/effects/lamps'
import {
  GLARE_ORDER, HeadlampBatch, glareFacing, headlampFitFor, headlampGeometry, headlampMounts, headlampPodGeometry,
} from '../../src/vehicles/effects/headlampOptics'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { orderFor } from '../../src/world/water/acrossSurface'
import { hasWaterSplit, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } from '../../src/world/water/sideOfSurface'

const kinds = ['buggy', 'hovercraft', 'jet'] as const
const id = headlampOptics.def.id
afterEach(() => { params.set(id, 0); resetWaterSplitSurface() })

/** Metres from `at` to the nearest vertex of `geometries`. */
function nearest(geometries: readonly T.BufferGeometry[], at: T.Vector3): number {
  let best = Infinity
  const v = new T.Vector3()
  for (const g of geometries) {
    const p = g.attributes.position
    for (let i = 0; i < p.count; i++) best = Math.min(best, v.fromBufferAttribute(p, i).distanceTo(at))
  }
  return best
}

describe('headlamp optics are enabled by default', () => {
  it('is on by default and is a world setting the room validates', () => {
    expect(defaultForChannel(headlampOptics.def, 'production')).toBe(1)
    expect(defaultForChannel(headlampOptics.def, 'beta')).toBe(1)
    expect(headlampOptics.def.scope).toBe('world')
    expect(params.get(id)).toBe(headlampOptics)
  })

  it('leaves every beam origin where it shipped while off, and moves only the jet\'s to its ribbon windows while on', () => {
    params.set(id, 0)
    for (const kind of [...kinds, 'tank'] as const) {
      const pose = lampPoseFor(kind), shipped = LAMP_POSES[kind]
      expect([pose.x, pose.y, pose.z, pose.restHeight], kind).toEqual([shipped.x, shipped.y, shipped.z, shipped.restHeight])
    }
    params.set(id, 1)
    expect(lampPoseFor('jet')).toBe(JET_RIBBON_POSE)
    for (const kind of ['buggy', 'hovercraft', 'tank'] as const) {
      const pose = lampPoseFor(kind), shipped = LAMP_POSES[kind]
      expect([pose.x, pose.y, pose.z], kind).toEqual([shipped.x, shipped.y, shipped.z])
    }
  })
})

describe('each lamp is seated on its body, at the origin of its beam', () => {
  it.each(kinds)('%s: two mirrored lamps whose lenses are centred on the beam origin', kind => {
    params.set(id, 1)
    const pose = lampPoseFor(kind), size = kind === 'jet' ? jetScale() : 1, fit = headlampFitFor(kind)!
    const mounts = headlampMounts(kind, pose, size)!
    expect(mounts).toHaveLength(2)
    const [left, right] = mounts
    expect(left.at.x).toBeCloseTo(-right.at.x, 9); expect(left.at.y).toBeCloseTo(right.at.y, 9); expect(left.at.z).toBeCloseTo(right.at.z, 9)
    // The beam leaves the lens: its centre is within the lens's own radius of the beam origin.
    const origin = new T.Vector3(pose.x, pose.y, pose.z).multiplyScalar(size)
    expect(right.at.distanceTo(origin)).toBeLessThan(Math.min(fit.rx, fit.ry) * size)
    // The lens faces ahead of the vehicle, never back at the driver.
    const out = new T.Vector3(0, 0, -1).applyQuaternion(right.quat)
    expect(out.z).toBeLessThan(-.5)
    expect(out.dot(lampAxis(pose, new T.Vector3()))).toBeGreaterThan(.5)
  })

  it('buggy: keeps the paint continuous around both recessed lenses', () => {
    const parts = buggyBody.build(0)
    const paint = parts.find(p => p.role === 'paint')!.geometry
    const { position, normal } = paint.attributes
    const pose = lampPoseFor('buggy'), fit = headlampFitFor('buggy')!
    for (const mount of headlampMounts('buggy', pose)!) {
      // The paint pattern uses both local position and normal. A split at a shared
      // corner makes the pattern jump even when the two pieces meet exactly.
      const seen = new Map<string, T.Vector3>()
      const local = mount.local.clone().invert()
      for (let i = 0; i < position.count; i++) {
        const point = new T.Vector3().fromBufferAttribute(position, i)
        if (point.distanceTo(mount.at) > 2 * fit.rx) continue
        const key = point.toArray().join(',')
        const n = new T.Vector3().fromBufferAttribute(normal, i)
        if (seen.has(key)) expect(n.dot(seen.get(key)!)).toBeCloseTo(1, 5)
        seen.set(key, n)
        // No paint may cover the centre of the glass.
        point.applyMatrix4(local)
        expect(Math.hypot(point.x, point.y)).toBeGreaterThan(1)
      }
      expect(seen.size).toBeGreaterThan(0)
    }
    for (const part of parts) part.geometry.dispose()
  })

  it('buggy: on the duct lamp of the generated body', () => {
    const body = buggyBody.build(0).filter(p => p.part === 'body')
    const lamps = [...body, ...buildParts(0, body.map(p => p.geometry)).pieces].filter(p => p.role === 'lamp').map(p => p.geometry)
    const right = headlampMounts('buggy', lampPoseFor('buggy'))![1]
    expect(nearest(lamps, right.at)).toBeLessThan(.06)
  })

  it('hovercraft: on the visor band of the Lowwing', () => {
    const band = (LOWWING_SPEC.build(1) as unknown as { head: T.BufferGeometry[] }).head
    const right = headlampMounts('hovercraft', lampPoseFor('hovercraft'))![1]
    expect(nearest(band, right.at)).toBeLessThan(.06)
  })

  it('jet: each beam starts at a ribbon window inside the opaque booms', () => {
    params.set(id, 1)
    const jet = new GameJet()
    try {
      jet.setLevel(0)
      jet.object.updateMatrixWorld(true)
      const windows = jet.object.getObjectByName('Jet ribbon windows') as T.Mesh
      const pose = lampPoseFor('jet')
      const ray = new T.Raycaster()
      for (const mount of headlampMounts('jet', pose, jetScale())!) {
        ray.set(mount.at.clone().add(new T.Vector3(0, 0, -1)), new T.Vector3(0, 0, 1))
        const hit = ray.intersectObject(windows, false)[0]
        expect(hit.point.z).toBeCloseTo(mount.at.z, 4)
        ray.ray.origin.x = Math.sign(mount.at.x) * 1.22 * jetScale()
        expect(ray.intersectObject(windows, false)).toHaveLength(0)
      }
      expect(Math.abs(pose.restHeight - (REST_HEIGHT.jet + pose.y * jetScale()))).toBeLessThan(.03)
      const packed = jet.near.object.children
        .filter((child): child is T.Mesh<T.BufferGeometry, T.Material> => child instanceof T.Mesh && !Array.isArray(child.material))
        .map(mesh => ({ mesh, sources: mergedSurfaces.get(mesh.material) ?? [] }))
        .find(({ sources }) => sources.some(material => roleOf(material) === 'lamp'))!
      const slot = packed.sources.findIndex(material => roleOf(material) === 'lamp')
      expect(Array.from(packed.mesh.geometry.getAttribute('surfaceId').array)).toContain(slot)
      const guide = packed.sources[slot]
      expect(guide.emissive.getHex()).toBe(0)
      jet.setHeadlampLevel(.5)
      expect(guide.emissive.r).toBeGreaterThan(0)
      jet.setHeadlampLevel(0)
      expect(guide.emissive.getHex()).toBe(0)
    } finally {
      jet.dispose()
    }
  })

  it('a kind without a fitted lamp has none', () => {
    expect(headlampMounts('tank', LAMP_POSES.tank)).toBeNull()
  })
})

describe('the lamp unit is smooth, closed toward the viewer and small', () => {
  it.each([['unit', headlampGeometry, 600], ['pod', headlampPodGeometry, 300]] as const)('%s', (name, build, budget) => {
    const g = build(), p = g.attributes.position, n = g.attributes.normal, part = g.attributes.lampPart
    expect(g.index!.count / 3).toBeLessThanOrEqual(budget)
    // Shared vertices: smooth shading, never a facet per triangle.
    expect(p.count).toBeLessThan(g.index!.count / 2)
    const v = new T.Vector3(), normal = new T.Vector3()
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i); normal.fromBufferAttribute(n, i)
      expect(Number.isFinite(v.x + v.y + v.z + normal.x + normal.y + normal.z)).toBe(true)
      expect(normal.length()).toBeCloseTo(1, 3)
      const r = Math.hypot(v.x, v.y)
      // The lens faces the viewer (-Z); the chrome outside it faces away from the axis.
      if (part.getX(i) === 1) expect(normal.z, `${name} lens vertex ${i}`).toBeLessThan(-.2)
      else if (r > 1.15 || name === 'pod') { if (r > .05) expect((normal.x * v.x + normal.y * v.y) / r, `${name} vertex ${i}`).toBeGreaterThan(0) }
    }
    g.dispose()
  })
})

describe('what the batch writes each frame', () => {
  /** A buggy at the origin facing -Z, and a camera at `eye`. */
  function frame(eye: T.Vector3, lit: number) {
    const batch = new HeadlampBatch(), camera = new T.PerspectiveCamera()
    camera.position.copy(eye); camera.lookAt(0, .4, -1.7); camera.updateMatrixWorld(true)
    const pose = lampPoseFor('buggy'), mounts = headlampMounts('buggy', pose)!
    batch.setCount(2)
    batch.begin(camera)
    batch.write(new T.Matrix4(), mounts, lampAxis(pose, new T.Vector3()), lit)
    batch.end()
    return batch
  }
  const light = (b: HeadlampBatch, i: number) => (b.housing.geometry.getAttribute('lampLight') as T.BufferAttribute).getX(i)

  it('from ahead at night: both lamps drawn, lit and glaring', () => {
    const b = frame(new T.Vector3(0, 1, -12), 1)
    expect(b.drawn).toEqual({ lamps: 2, pods: 0, glares: 2 })
    expect(light(b, 0)).toBeGreaterThan(.8); expect(light(b, 1)).toBeGreaterThan(.8)
    b.dispose()
  })

  it('keeps the front-facing glare on a moving lamp while it fades, on either side of water', () => {
    const up = headlightFadeIn.value, down = headlightFadeOut.value
    const batch = new HeadlampBatch()
    try {
      params.set(headlightFadeIn.def.id, .45)
      const vehicle = new T.Matrix4().makeTranslation(124, -20, 45)
      const camera = new T.PerspectiveCamera()
      camera.position.set(124, -19, 35)
      camera.lookAt(124, -20, 45)
      camera.updateMatrixWorld(true)
      const pose = lampPoseFor('buggy')
      batch.setCount(2)
      batch.begin(camera)
      batch.write(vehicle, headlampMounts('buggy', pose)!, lampAxis(pose, new T.Vector3()), .5)
      batch.end()
      expect(batch.drawn.glares).toBe(2)
      for (const glare of [batch.glare, batch.glareBeyond]) {
        const matrix = new T.Matrix4()
        glare.getMatrixAt(0, matrix)
        expect(new T.Vector3().setFromMatrixPosition(matrix).distanceTo(new T.Vector3(124, -20, 45))).toBeLessThan(3)
        // Three transforms positionLocal by the instance matrix before evaluating positionNode.
        const node = (glare.material as T.NodeMaterial).positionNode
        let retainsMount = node === null
        node?.traverse(n => { if (n === positionLocal) retainsMount = true })
        expect(retainsMount, glare.name).toBe(true)
        expect(batch.fading.value).toBe(1)
      }
      params.set(headlightFadeIn.def.id, 0)
      params.set(headlightFadeOut.def.id, 0)
      batch.begin(camera)
      expect(batch.fading.value).toBe(0)
    } finally {
      params.set(headlightFadeIn.def.id, up)
      params.set(headlightFadeOut.def.id, down)
      batch.dispose()
    }
  })

  it('from behind and from the seat: the lamps are drawn but no glare is', () => {
    for (const eye of [new T.Vector3(0, 3, 8), new T.Vector3(0, .9, -.2)]) {
      const b = frame(eye, 1)
      expect(b.drawn.lamps).toBe(2); expect(b.drawn.glares).toBe(0)
      b.dispose()
    }
    expect(glareFacing(0)).toBe(0); expect(glareFacing(-1)).toBe(0); expect(glareFacing(1)).toBe(1)
  })

  it('switched off: chrome and glass only, nothing emitted', () => {
    const b = frame(new T.Vector3(0, 1, -12), 0)
    expect(b.drawn).toEqual({ lamps: 2, pods: 0, glares: 0 })
    expect(light(b, 0)).toBe(0); expect(light(b, 1)).toBe(0)
    b.dispose()
  })

  it('under water it burns brighter with the beam\'s gain', () => {
    const air = frame(new T.Vector3(0, 1, -12), 1), deep = frame(new T.Vector3(0, 1, -12), 2.1)
    expect(light(deep, 0) / light(air, 0)).toBeCloseTo(2.1, 5)
    air.dispose(); deep.dispose()
  })

  it('a slot a vehicle no longer writes is collapsed, not left drawn', () => {
    const b = frame(new T.Vector3(0, 1, -12), 1)
    b.begin(new T.PerspectiveCamera()); b.end()
    const m = new T.Matrix4()
    for (const mesh of [b.housing, b.glare]) for (let i = 0; i < 2; i++) { mesh.getMatrixAt(i, m); expect(m.determinant()).toBe(0) }
    b.dispose()
  })

  it('two empty frames in a row still send every slot a lamp was ever written to', () => {
    const b = frame(new T.Vector3(0, 1, -12), 1)
    b.begin(new T.PerspectiveCamera()); b.end()
    b.begin(new T.PerspectiveCamera()); b.end()
    for (const mesh of [b.housing, b.glare]) expect(mesh.instanceMatrix.updateRanges[0].count, mesh.name).toBeGreaterThanOrEqual(2 * 16)
    b.dispose()
  })

  it('a batch nothing has written to draws nothing, whoever shows it', () => {
    const b = new HeadlampBatch()
    b.setCount(8)
    for (const mesh of [b.housing, b.pods, b.glare, b.glareBeyond]) expect((mesh.instanceMatrix.array as Float32Array).some(v => v !== 0)).toBe(false)
    b.dispose()
  })

  it('a jet with fitted ribbons writes only its lens glare', () => {
    params.set(id, 1)
    const batch = new HeadlampBatch(), camera = new T.PerspectiveCamera()
    camera.position.set(0, 1, -12); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true)
    const pose = lampPoseFor('jet')
    batch.setCount(2); batch.begin(camera)
    batch.write(new T.Matrix4(), headlampMounts('jet', pose, jetScale())!, lampAxis(pose, new T.Vector3()), 1, jetScale())
    batch.end()
    expect(batch.drawn).toEqual({ lamps: 0, pods: 0, glares: 2 })
    batch.dispose()
  })
})

describe('the glare takes part in the water\'s draw order and cleans up', () => {
  it('draws its far half before the water, only while a water surface is live', () => {
    const batch = new HeadlampBatch()
    expect(batch.glare.renderOrder).toBe(GLARE_ORDER)
    expect(batch.glare.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    expect(batch.glareBeyond.renderOrder).toBe(orderFor(GLARE_ORDER, true))
    expect(batch.glareBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(batch.glare.userData.splitAcrossWater).toBe(true); expect(batch.glareBeyond.userData.splitAcrossWater).toBe(true)
    // One material for both halves; the far half is told by its mesh (waterHalfWeight 'auto').
    expect(batch.glare.material).toBe(batch.glareBeyond.material)
    expect(batch.glareBeyond.userData.waterFarHalf).toBe(true)
    expect(batch.glareBeyond.parent).toBe(batch.glare)
    expect(batch.glareBeyond.visible).toBe(false)
    setWaterSplitSurface(true, 0, true); syncWaterHalves()
    expect(hasWaterSplit()).toBe(true); expect(batch.glareBeyond.visible).toBe(true)
    // The lamps themselves are opaque: they sort with the body they sit on.
    for (const mesh of [batch.housing, batch.pods]) expect((mesh.material as T.Material).transparent).toBe(false)
    batch.dispose()
  })

  it('leaves nothing in the scene after disposal', () => {
    const scene = new T.Scene(), batch = new HeadlampBatch()
    scene.add(...batch.meshes)
    expect(scene.children).toHaveLength(3)
    batch.dispose()
    expect(scene.children).toHaveLength(0)
    expect(batch.glareBeyond.parent).toBeNull()
    setWaterSplitSurface(true, 0, true); batch.glareBeyond.visible = false; syncWaterHalves()
    // No longer tracked: a live water surface does not bring a disposed half back.
    expect(batch.glareBeyond.visible).toBe(false)
  })
})
