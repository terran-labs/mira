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

  it('keeps the same clear pass for both viewers and returns within the ray’s own speed', () => {
    const rig = new MantaRig(1)
    rig.shapeJob.now()
    const mesh = new T.SkinnedMesh(rig.geometry)
    mesh.bind(rig.skin.skeleton, new T.Matrix4())
    const pos = rig.geometry.attributes.position
    const vertex = new T.Vector3(), eye = { x: 16, y: -14, z: 18 }
    const water = { heightAt: () => -35, liquidKindAt: () => 'water' as const, liquidLevelAt: () => 0, liquidHeightAt: () => 0 }
    const run = (xs: number[], action: 'park' | 'drift' | 'stop' | 'land',
      join = -360, cull = false, stride = 1, remove = 360) => {
      const field = new AbyssalField(water, 880)
      // At zero the free circuit crosses the parked hull, heading along Z.
      const ray = { cx: 0, cz: 0, y: eye.y, a: 16, b: 14, ct: 1, st: 0, turn: 0, rate: .15,
        scale: 2.5, phase: 0, rank: 0, heave: 0, hue: 0, ox: 0, oy: 0, oz: 0, flare: 0 }
      field.cellAt(10, 10).mantas.unshift(ray)
      const hulls = xs.map(x => ({ x, y: ray.y, z: 0, radius: 2.2, vx: 0, vy: 0, vz: 0, beam: 0, fx: 0, fy: 0, fz: -1 }))
      const h = hulls[0], dt = stride / 60, maxStep = ray.a * Math.abs(ray.rate) * dt
      const bounds = new T.Box3(), now = new T.Box3(), swept = new T.Box3()
      const last = hulls.map(() => new T.Box3()), origin = new T.Vector3()
      const path: number[] = [], previous = new T.Vector3(), point = new T.Vector3()
      let seen = false, peak = 0, gap = Infinity
      for (let j = cull ? -360 : join; j <= 1800; j += stride) {
        const t = j / 60, hidden = cull && j >= join - 132 && j < join
        const distance = Math.max(-2 - t, 0, t - 1), direction = t < -2 ? -1 : t > 1 ? 1 : 0
        if (action === 'drift') { h.x = ray.a + .05 * t; h.vx = .05 }
        if (action === 'stop') { h.x = ray.a + 1.5 * distance; h.vx = 1.5 * direction }
        if (action === 'land') { h.y = ray.y + 2.5 * distance; h.vy = 2.5 * direction }
        field.step(dt, hidden ? { ...eye, x: -230 } : eye, j <= remove ? hulls : [], 1, 880, t)
        if (hidden) { seen = false; continue }
        const k = field.mantaPose.findIndex((v, i) => i % 4 === 2 && i < field.mantaCount * 4 && v === 0) - 2
        if (k < 0) throw Error('Manta disappeared on approach')
        // Measure in metres before the world coordinates round to float on upload.
        point.set(ray.a * Math.cos(t * ray.rate) + ray.ox, ray.y + ray.oy, ray.b * Math.sin(t * ray.rate) + ray.oz)
        if (seen) peak = Math.max(peak, previous.distanceTo(point))
        previous.copy(point)
        seen = true
        const yaw = field.mantaPose[k], bank = field.mantaPose[k + 1]
        if (j >= Math.max(0, join)) path.push(field.mantaAt[k], field.mantaAt[k + 1], field.mantaAt[k + 2], yaw, bank)
        if (j > remove || join !== -360 || stride !== 1) continue
        rig.pose(0, t, 0, bank)
        // A box around both endpoints in the hull's frame contains every
        // triangle swept between them, even while the wings are folding.
        const c = Math.cos(yaw), s = Math.sin(yaw)
        bounds.makeEmpty()
        for (let i = 0; i < pos.count; i++) {
          mesh.applyBoneTransform(i, vertex.fromBufferAttribute(pos, i))
          vertex.set(vertex.x * c + vertex.z * s, vertex.y, vertex.z * c - vertex.x * s)
          bounds.expandByPoint(vertex.multiplyScalar(ray.scale))
        }
        for (const [i, hull] of hulls.entries()) {
          now.copy(bounds).translate(vertex.set(field.mantaAt[k] - hull.x, field.mantaAt[k + 1] - hull.y, field.mantaAt[k + 2] - hull.z))
          gap = Math.min(gap, swept.copy(last[i]).union(now).distanceToPoint(origin) - hull.radius)
          last[i].copy(now)
        }
      }
      expect(peak).toBeLessThanOrEqual(maxStep + 1e-12)
      if (join === -360 && stride === 1) expect(gap).toBeGreaterThan(0)
      expect(Math.hypot(ray.ox, ray.oy, ray.oz)).toBeLessThan(.001)
      return path
    }
    try {
      for (const xs of [[7.8, 13.5], [13.5, 19], [13.6, 18.1], [16.25]]) {
        const path = run(xs, 'park')
        expect(run(xs, 'park', 0)).toEqual(path)
        expect(run(xs, 'park', 0, true)).toEqual(path)
        if (xs.length > 1) expect(run([...xs].reverse(), 'park')).toEqual(path)
      }
      for (const action of ['park', 'land', 'stop', 'drift'] as const) {
        const xs = action === 'park' ? [13.5, 19] : [16]
        const path = run(xs, action)
        const join = action === 'land' ? 197 : 361
        expect(run(xs, action, join)).toEqual(path.slice(join * 5))
        expect(run(xs, action, join, true)).toEqual(path.slice(join * 5))
        expect(run(xs, action, -360, false, 2)).toEqual(path.filter((_, i) => i % 10 < 5))
      }
      // An interrupted dive must not drag the ray farther from the circuit,
      // or depend on how many frames the observer saw on the way back.
      const xs = [7.8, 13.5]
      const path = run(xs, 'park', -360, false, 1, 0)
      expect(run(xs, 'park', -360, false, 2, 0)).toEqual(path.filter((_, i) => i % 10 < 5))
      const early = run(xs, 'park', -360, false, 1, -330)
      expect(early).toEqual(run(xs, 'park', 0, false, 1, -330))
    } finally {
      ;(mesh.material as T.Material).dispose()
      rig.geometry.dispose()
      rig.dispose()
    }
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
