import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { validateShaderMesh } from '../lib/shaderScope'
import { MantaRig } from '../../src/world/water/mantaRig'
import { AbyssalFauna, AbyssalField } from '../../src/world/water/AbyssalFauna'
import { mantaFocusPass } from '../../src/world/water/mantaFocusDepth'

describe('the manta in open water', () => {
  it('keeps one working skin on the visual and focus draws through covered entry', () => {
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const fauna = new AbyssalFauna(scene, { heightAt: () => -35 }, camera, true)
    const mesh = fauna.mantas, rig = fauna.mantaRig
    const focus = mantaFocusPass(scene, camera)
    try {
      const proxy = focus.pass.scene.children[0] as T.Mesh
      expect(proxy.geometry).toBe(mesh.geometry)
      const layout = Object.values(mesh.geometry.attributes)
      expect(rig.shapeJob.done).toBe(false)
      expect(mesh.geometry.instanceCount).toBe(0)
      rig.shapeJob.now()
      expect(Object.values(mesh.geometry.attributes).every((a, i) => a === layout[i])).toBe(true)
      for (const draw of [mesh, proxy]) {
        expect(validateShaderMesh(draw)).toEqual([])
        expect(validateShaderMesh(draw, { backends: ['wgsl'], features: ['shader-f16'] })).toEqual([])
      }
    } finally {
      fauna.dispose()
      focus.pass.dispose()
    }
  })

  it('moves the tips and unfurls the head fins without a jump, even after a long pause', () => {
    const rig = new MantaRig(2)
    try {
      rig.shapeJob.now()
      const g = rig.geometry, p = g.attributes.position, uv = g.attributes.faunaPart
      const mesh = new T.SkinnedMesh(g)
      mesh.bind(rig.skin.skeleton, new T.Matrix4())
      const ids = Array.from({ length: p.count }, (_, i) => i)
      const wing = ids.find(i => p.getX(i) > .99)!
      const fin = ids.find(i => uv.getZ(i) === 2 && uv.getY(i) > .96)!
      const point = (i: number, dt: number) => {
        rig.pose(0, 1_800_000_000 + dt, .31, .2)
        return mesh.applyBoneTransform(i, new T.Vector3().fromBufferAttribute(p, i))
      }
      for (const id of [wing, fin]) {
        const start = point(id, 0)
        let longest = 0, when = 0, previous = start, travel = 0
        for (let j = 1; j <= 15 * 60; j++) {
          const now = point(id, j / 60), step = previous.distanceTo(now)
          if (step > longest) { longest = step; when = j }
          travel = Math.max(travel, start.distanceTo(now))
          previous = now
        }
        expect(travel).toBeGreaterThan(.01)
        previous = point(id, (when - 1) / 60)
        for (let j = 1; j <= 16; j++) {
          const now = point(id, (when - 1 + j / 16) / 60)
          expect(previous.distanceTo(now)).toBeLessThan(longest / 8)
          previous = now
        }
        rig.pose(1, 1_800_001_000, .87, -.2)
        expect(point(id, 0)).toEqual(start)
      }
      ;(mesh.material as T.Material).dispose()
    } finally {
      rig.geometry.dispose()
      rig.dispose()
    }
  })

  it.each([0, .05])('swims round a hull drifting at %s m/s and returns to its circuit', speed => {
    const field = new AbyssalField({
      heightAt: () => -35, liquidKindAt: () => 'water', liquidLevelAt: () => 0, liquidHeightAt: () => 0,
    }, 880)
    // A known course crosses the hull centre at t = 0, travelling along Z.
    const ray = { cx: 0, cz: 0, y: -14, a: 16, b: 14, ct: 1, st: 0, turn: 0, rate: .15,
      scale: 2.5, phase: 0, rank: 0, heave: 0, hue: 0, ox: 0, oy: 0, oz: 0, flare: 0 }
    field.cellAt(10, 10).mantas.unshift(ray)
    const hull = { x: ray.a, y: ray.y, z: 0, radius: 2.2, vx: speed, vy: 0, vz: 0, beam: 0, fx: 0, fy: 0, fz: -1 }
    let last: T.Vector3 | undefined
    const sweep = new T.Line3(), centre = new T.Vector3(), closest = new T.Vector3()
    let nearest = Infinity, largestStep = 0
    for (let j = -360; j <= 360; j++) {
      hull.x = ray.a + speed * j / 60
      field.step(1 / 60, hull, [hull], 1, 880, j / 60)
      const row = field.mantaPose.findIndex((v, k) => k % 4 === 2 && k < field.mantaCount * 4 && v === 0)
      if (row < 0) throw Error('Manta disappeared during the pass')
      const point = new T.Vector3().fromArray(field.mantaAt, row - 2).sub(new T.Vector3(hull.x, hull.y, hull.z))
      if (last) {
        sweep.set(last, point).closestPointToPoint(centre, true, closest)
        nearest = Math.min(nearest, closest.length())
        largestStep = Math.max(largestStep, point.distanceTo(last))
      }
      last = point
    }
    expect(nearest).toBeGreaterThan(hull.radius)
    expect(largestStep).toBeLessThan(hull.radius / 4)
    for (let j = 1; j <= 240; j++) field.step(.1, hull, [], 1, 880, 6 + j * .1)
    expect(Math.hypot(ray.ox, ray.oy, ray.oz)).toBeLessThan(.001)
  })

  it('keeps every triangle facing out as the wings roll and the head fins open', () => {
    const rig = new MantaRig(1)
    rig.shapeJob.now()
    const mesh = new T.SkinnedMesh(rig.geometry)
    mesh.bind(rig.skin.skeleton, new T.Matrix4())
    const { position, normal, skinWeight, skinIndex } = rig.geometry.attributes
    const matrix = new T.Matrix4(), a = new T.Vector3(), b = new T.Vector3(), face = new T.Vector3()
    const points = Array.from({ length: position.count }, () => new T.Vector3())
    const normals = points.map(() => new T.Vector3())
    const tri = rig.geometry.index!.array
    try {
      for (let k = 0; k < points.length; k++) {
        const w = new T.Vector4().fromBufferAttribute(skinWeight as T.BufferAttribute, k)
        expect(w.dot(new T.Vector4(1, 1, 1, 1))).toBeCloseTo(1, 6)
        expect(Math.min(...w.toArray())).toBeGreaterThanOrEqual(0)
      }
      for (let frame = 0; frame < 48; frame++) {
        rig.pose(0, frame * .27, .34, .62 * Math.sin(frame * .3))
        for (let k = 0; k < points.length; k++) {
          mesh.applyBoneTransform(k, points[k].fromBufferAttribute(position, k))
          normals[k].setScalar(0)
          for (let j = 0; j < 4; j++) {
            const w = skinWeight.getComponent(k, j)
            if (!w) continue
            matrix.fromArray(rig.skin.skeleton.boneMatrices!, 16 * skinIndex.getComponent(k, j))
            normals[k].addScaledVector(a.fromBufferAttribute(normal, k).transformDirection(matrix), w)
          }
        }
        for (let k = 0; k < tri.length; k += 3) {
          const i = tri[k], j = tri[k + 1], h = tri[k + 2]
          face.crossVectors(a.subVectors(points[j], points[i]), b.subVectors(points[h], points[i]))
          if (!(face.dot(a.copy(normals[i]).add(normals[j]).add(normals[h])) > 0)) {
            throw Error(`Manta folded at frame ${frame}, vertices ${i}, ${j}, ${h}`)
          }
        }
      }
    } finally {
      ;(mesh.material as T.Material).dispose()
      rig.geometry.dispose()
      rig.dispose()
    }
  })
})
