import * as T from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { createLiquidState } from '../../src/vehicles/lava'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { reyBootSize, reyFaceDepth, reyFingerLength, reyWeave } from '../../src/vehicles/rey/params'
import { buildSculpt, REY_SCULPT_SOLE_Y, type ReySculpt } from '../../src/vehicles/rey/sculpt'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { wetDarkening } from '../../src/vehicles/skins/wetSurface'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

import { ReySkeleton } from '../../src/vehicles/rey/skeleton'

function rig() {
  const joints = new ReySkeleton()
  return { root: joints.object, joints }
}

describe('Rey sculpt', () => {
  it('keeps both cuff openings flush with the shins from standing through a board landing', () => {
    const rider = new ReyRig()
    const size = reyBootSize.value
    try {
      for (const level of [0, 1, 2] as const) {
        rider.setDetail(level)
        const body = rider.object.getObjectByName(`rey-sculpt-${level}`)!.getObjectByName('rey-sculpt-body') as T.SkinnedMesh
        const { position, skinIndex } = body.geometry.attributes
        const vertices = Array.from({ length: position.count }, (_, i) => i)
        const bones = body.skeleton.bones
        const ankles = bones.filter(b => b.matrix.elements[13] === rider.leftLeg.ankle.position.y)
        expect(ankles).toHaveLength(2)
        const pairs = ankles.flatMap(bone => {
          const knee = bones.indexOf(bone.parent as T.Bone), ankle = bones.indexOf(bone)
          // The suit ends at the cuff. Match both sides of the entire seam in bind space.
          const shin = vertices.filter(i => skinIndex.getX(i) === knee)
          const bottom = Math.min(...shin.map(i => position.getY(i)))
          const seam = vertices.filter(i => Math.abs(position.getY(i) - bottom) < 1e-6)
          const ends = seam.filter(i => skinIndex.getX(i) === knee)
          const rim = seam.filter(i => skinIndex.getX(i) === ankle)
          expect(ends.length).toBeGreaterThanOrEqual(3)
          expect(rim).toHaveLength(ends.length)
          // Left and right legs wind from their outside edges, boots from +X.
          return ends.map(i => {
            const a = new T.Vector3().fromBufferAttribute(position, i)
            const j = rim.find(k => a.distanceToSquared(new T.Vector3().fromBufferAttribute(position, k)) < 1e-10)
            if (j === undefined) throw Error('Open cuff in the bind pose')
            return [i, j]
          })
        })
        const a = new T.Vector3(), b = new T.Vector3()
        for (const scale of [reyBootSize.def.min!, reyBootSize.def.default, reyBootSize.def.max!]) {
          params.set(reyBootSize.def.id, scale)
          for (const [boardBlend, crouch] of [[0, 0], [1, 0], [1, .5], [1, 1]]) {
            const speed = boardBlend * 10
            rider.update({ dt: 1 / 60, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0,
              steer: 0, grounded: true, boardBlend, bankRad: 0, glideBlend: 0, towed: false, crouch, reset: true })
            rider.object.updateMatrixWorld(true)
            const gaps = pairs.map(([i, j]) => body.getVertexPosition(i, a).distanceTo(body.getVertexPosition(j, b)))
            expect(Math.max(...gaps), `LOD ${level}, size ${scale}, board ${boardBlend}, crouch ${crouch}`).toBeLessThan(.0001)
          }
        }
      }
    } finally {
      params.set(reyBootSize.def.id, size)
      rider.dispose()
    }
  })

  it('uses a shared vertex color lookup only for the near head and middle showroom meshes', () => {
    const sceneRoot = new T.Group()
    sceneRoot.userData.vehicleHeat = createLiquidState()
    const fixtures = ([0, 1, 2] as const).map(level => {
      const { root, joints } = rig()
      const sculpt = buildSculpt(joints, level)
      sceneRoot.add(root)
      root.add(sculpt.object)
      return {
        sculpt,
        body: sculpt.object.getObjectByName('rey-sculpt-body') as T.Mesh,
        head: joints.head.getObjectByName('rey-sculpt-head') as T.Mesh | undefined,
      }
    })
    const prior = vehicleShading.value
    const priorWeave = reyWeave.value
    let removeShowroom: (() => void) | undefined
    // The skinned head asks the offline builder how many bone matrices fit.
    const builder = T.NodeBuilder.prototype as T.NodeBuilder & { getUniformBufferLimit(): number }
    const limit = vi.spyOn(builder, 'getUniformBufferLimit').mockReturnValue(65536)
    try {
      params.set(reyWeave.def.id, false)
      params.set(vehicleShading.def.id, 2)
      removeShowroom = applySharedPlainShowroom(sceneRoot)
      const [near, middle, far] = fixtures
      const head = near.head!
      // Mobile shares one vehicle tier between Medium and High. A player
      // upgrading must see threads, but an Auto drop must reuse the warm program.
      const medium = near.body.material
      const panel = near.body.geometry.getAttribute('reyPanel')
      expect(panel).toBeDefined()
      expect(Array.from({ length: panel.count }, (_, i) => panel.getZ(i)).some(n => n < 0)).toBe(true)
      expect(Array.from({ length: panel.count }, (_, i) => panel.getW(i)).includes(-1)).toBe(true)
      expect(buildStages(near.body, T.WGSLNodeBuilder).vertex).toContain('reyPanel')
      params.set(reyWeave.def.id, true)
      const high = near.body.material
      expect(high).not.toBe(medium)
      params.set(reyWeave.def.id, false)
      expect(near.body.material).toBe(high)
      expect(head.material).toBe(middle.body.material)
      // Distant and ordinary vehicle meshes have no bind pattern to feed the suit shader.
      expect(near.body.material).not.toBe(far.body.material)
      expect(head.material).not.toBe(near.body.material)
      for (const [language, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
        const { vertex, fragment } = buildStages(head, Builder)
        expect(vertex).toMatch(/vShowPackedBaseColor\s*=/)
        expect(fragment).toContain('vShowPackedBaseColor')
        expect(shaderScopeErrors(vertex, fragment, language)).toEqual([])
        const suit = buildStages(near.body, Builder)
        expect(shaderScopeErrors(suit.vertex, suit.fragment, language)).toEqual([])
        expect(suit.vertex).toContain('reyPattern')
        expect(suit.vertex).toContain('reyPanel')
        expect(far.body.geometry.hasAttribute('reyPattern')).toBe(false)
      }
    } finally {
      limit.mockRestore()
      removeShowroom?.()
      params.set(reyWeave.def.id, priorWeave)
      params.set(vehicleShading.def.id, prior)
      for (const { sculpt } of fixtures) sculpt.dispose()
    }
  })

  it('preserves a dark custom jaw across detail levels and only blends wet-compatible neighbors', () => {
    const accent = '#172639'
    const nearRig = rig()
    const near = buildSculpt(nearRig.joints, 0)
    const middle = buildSculpt(rig().joints, 1)
    const surface = (mesh: T.Object3D | undefined, skinHex: string) => {
      if (!(mesh instanceof T.Mesh) || Array.isArray(mesh.material)) throw new Error('Expected a packed sculpt mesh')
      const palette = mergedSurfaces.get(mesh.material)!
      expect(palette.length).toBeLessThanOrEqual(16)
      const { surfaceId } = mesh.geometry.attributes
      const index = mesh.geometry.index!
      const { start, count } = mesh.geometry.drawRange
      const skin = palette.findIndex(material => material.color.getHexString() === skinHex.slice(1))
      expect(skin).toBeGreaterThanOrEqual(0)
      const skinSlots = new Set<number>()
      const otherBlends = new Set<number>()
      for (let i = start; i < Math.min(start + count, index.count); i += 3) {
        const ids = [surfaceId.getX(index.getX(i)), surfaceId.getX(index.getX(i + 1)),
          surfaceId.getX(index.getX(i + 2))]
        const first = Math.min(...ids), last = Math.max(...ids)
        if (first === last) continue
        if (first >= skin && last <= skin + 2) {
          for (const id of ids) skinSlots.add(id)
        } else {
          // The iris still interpolates only its two adjacent slots.
          expect(first).toBeGreaterThan(skin + 2)
          expect(last).toBe(first + 1)
          otherBlends.add(first)
        }
        const a = palette[first]
        // Wet film can round to the middle slot even if a triangle skips it.
        for (let slot = first + 1; slot <= last; slot++) {
          const b = palette[slot]
          expect(wetDarkening(roleOf(a, mesh.name), a.roughness))
            .toBe(wetDarkening(roleOf(b, mesh.name), b.roughness))
        }
      }
      expect(skinSlots).toEqual(new Set([skin, skin + 1, skin + 2]))
      expect(otherBlends.size).toBe(1)
      const base = palette[skin].color, blend = palette[skin + 1].color, jaw = palette[skin + 2].color
      expect(blend.r).toBeGreaterThan(base.r)
      expect(blend.r).toBeLessThan(jaw.r)
      return { blend: blend.clone(), jaw: jaw.clone() }
    }
    try {
      const nearHead = nearRig.joints.head.getObjectByName('rey-sculpt-head')
      const middleBody = middle.object.getObjectByName('rey-sculpt-body')
      for (const sculpt of [near, middle]) sculpt.setColors('#e4ceaf', accent)
      const custom = surface(nearHead, accent)
      expect(surface(middleBody, accent)).toEqual(custom)
      const darkerGreen = '#123320'
      for (const sculpt of [near, middle]) sculpt.setColors('#e4ceaf', darkerGreen)
      const retinted = surface(nearHead, darkerGreen)
      expect(retinted.jaw).not.toEqual(custom.jaw)
      expect(surface(middleBody, darkerGreen)).toEqual(retinted)
    } finally {
      near.dispose()
      middle.dispose()
    }
  })

  it('keeps moving eye surfaces inside the sockets and covers both pupils on a blink', () => {
    const { joints } = rig()
    const sculpt = buildSculpt(joints, 0)
    const depth = reyFaceDepth.value
    try {
      const head = joints.head.getObjectByName('rey-sculpt-head') as T.SkinnedMesh<T.BufferGeometry, T.Material>
      const { position: p, surfaceId } = head.geometry.attributes
      sculpt.setColors('#f2e5cf', '#ef7719')
      const palette = mergedSurfaces.get(head.material)!
      const skin = palette.findIndex(m => m.color.getHex() === 0xef7719)
      const white = palette.findIndex(m => m.color.getHex() === 0xffefd7)
      // Measure the actual rim of the white, independent of the authored eye size.
      const rim = new T.Box3()
      for (let i = 0; i < p.count; i++) {
        if (surfaceId.getX(i) === white && p.getX(i) > 0) rim.expandByPoint(new T.Vector3().fromBufferAttribute(p, i))
      }
      const center = rim.getCenter(new T.Vector3()), radius = rim.getSize(new T.Vector3()).multiplyScalar(.5)
      expect(radius.x * radius.y).toBeGreaterThan(0)
      // The white and both lids once ended at exactly the same depth. Sample the
      // actual boundary vertices on both eyes, where bright pinholes appeared.
      const edge: number[] = []
      for (let i = 0; i < p.count; i++) {
        if (surfaceId.getX(i) !== white) continue
        const u = (Math.abs(p.getX(i)) - center.x) / radius.x, v = (p.getY(i) - center.y) / radius.y
        if (u * u + v * v >= 1 - 1e-5) edge.push(i)
      }
      for (const side of [-1, 1]) expect(edge.some(i => side * p.getX(i) > 0)).toBe(true)
      joints.object.updateMatrixWorld(true)
      const origin = joints.head.getWorldPosition(new T.Vector3())
      const probe = new T.Raycaster(new T.Vector3(), new T.Vector3(0, 0, 1))
      for (const scale of [reyFaceDepth.def.min!, depth, reyFaceDepth.def.max!]) {
        params.set(reyFaceDepth.def.id, scale)
        sculpt.update()
        const rest = p.array.slice()
        const vertex = new T.Vector3()
        let furthest = 0, slide = 0, lid = 0
        for (let b = 0; b <= 10; b++) for (let g = -10; g <= 10; g++) {
          sculpt.update(0, { blink: b / 10, gaze: g / 10 })
          joints.object.updateMatrixWorld(true)
          for (let i = 0; i < p.count; i++) {
            const { x, y, z } = head.getVertexPosition(i, vertex)
            if (Math.abs(x - rest[i * 3]) + Math.abs(y - rest[i * 3 + 1]) + Math.abs(z - rest[i * 3 + 2]) < 1e-7) continue
            if (!Number.isFinite(x + y + z)) throw new Error('Non-finite eye vertex')
            slide = Math.max(slide, Math.abs(x - rest[i * 3]))
            lid = Math.max(lid, Math.abs(y - rest[i * 3 + 1]))
            furthest = Math.max(furthest, ((Math.abs(x) - center.x) / radius.x) ** 2 + ((y - center.y) / radius.y) ** 2)
          }
          if (g === 0) for (const i of edge) {
            probe.ray.origin.set(p.getX(i), p.getY(i), -1).add(origin)
            const hit = probe.intersectObject(head, false)[0]
            if (!hit || surfaceId.getX(hit.face!.a) !== skin || hit.point.z - origin.z >= p.getZ(i) - 1e-6) {
              throw new Error(`Uncovered sclera at vertex ${i}, blink ${b / 10}, face depth ${scale}`)
            }
          }
          if ((b === 0 || b === 10) && g % 10 === 0) for (const side of [-1, 1]) {
            const ray = new T.Raycaster(new T.Vector3(side * center.x + radius.x * .05, center.y, -1).add(origin), new T.Vector3(0, 0, 1))
            const hit = ray.intersectObject(head, false)[0]
            expect(surfaceId.getX(hit.face!.a) === skin).toBe(b === 10)
          }
        }
        expect(furthest).toBeLessThanOrEqual(1 + 1e-5)
        expect(slide).toBeGreaterThan(0)
        expect(lid).toBeGreaterThan(0)
        sculpt.update()
        expect(p.array).toEqual(rest)
      }
    } finally {
      params.set(reyFaceDepth.def.id, depth)
      sculpt.dispose()
    }
  })

  it.each([1, 2] as const)('leaves the LOD %i buffer untouched during eye motion', level => {
    const sculpt = buildSculpt(rig().joints, level)
    try {
      const mesh = sculpt.object.getObjectByName('rey-sculpt-body') as T.SkinnedMesh
      const position = mesh.geometry.getAttribute('position') as T.BufferAttribute
      const version = position.version, rest = position.array.slice()
      sculpt.update(0, { blink: 1, gaze: -1 })
      expect(position.version).toBe(version)
      expect(position.array).toEqual(rest)
    } finally {
      sculpt.dispose()
    }
  })

  it('keeps the cloth finish when crossing between near and middle', () => {
    const near = buildSculpt(rig().joints, 0)
    const middle = buildSculpt(rig().joints, 1)
    const chestFinish = (sculpt: ReySculpt) => {
      const body = sculpt.object.getObjectByName('rey-sculpt-body')
      if (!(body instanceof T.SkinnedMesh) || Array.isArray(body.material)) throw new Error('Expected the packed Rey body')
      const bones = body.skeleton.bones
      // Sample the back of the suit, clear of the breastplate.
      const torso = bones.findIndex(bone => bone.name === 'rey-chest')
      const { position, skinIndex, surfaceId } = body.geometry.attributes
      let chest = -1
      for (let i = 0; i < position.count; i++) {
        if (skinIndex.getX(i) === torso && (chest === -1 || position.getZ(i) > position.getZ(chest))) chest = i
      }
      if (chest === -1) throw new Error('Expected torso vertices in the packed Rey body')
      const slot = surfaceId.getX(chest)
      const material = mergedSurfaces.get(body.material)?.[slot]
      if (!material) throw new Error('Expected a chest material in the merged palette')
      return { slot, color: material.color.getHex(), roughness: material.roughness, metalness: material.metalness }
    }
    try {
      const original = chestFinish(near)
      expect(chestFinish(middle)).toEqual(original)
      for (const sculpt of [near, middle]) sculpt.setColors('#c6d3e2', '#39a860', '#b0a5ca')
      const tinted = chestFinish(near)
      expect(tinted.color).not.toBe(original.color)
      expect(chestFinish(middle)).toEqual(tinted)
    } finally {
      near.dispose()
      middle.dispose()
    }
  })

  it.each([0, 1, 2] as const)('keeps the sole planted when changing LOD %i proportions', level => {
    const { root, joints } = rig()
    const controls = [reyFaceDepth, reyFingerLength, reyBootSize]
    const originals = controls.map(control => control.value)
    controls.forEach(control => params.set(control.def.id, 1))
    const sculpt = buildSculpt(joints, level)
    root.add(sculpt.object)
    try {
      const body = sculpt.object.getObjectByName('rey-sculpt-body') as T.SkinnedMesh
      const head = joints.head.getObjectByName('rey-sculpt-head') as T.Mesh | undefined
      const position = body.geometry.getAttribute('position') as T.BufferAttribute
      const facePosition = (head ?? body).geometry.getAttribute('position') as T.BufferAttribute
      const originalBody = position.array.slice()
      const originalFace = facePosition.array.slice()
      const originalNormal = body.geometry.attributes.normal.array.slice()
      const sole = new T.Vector3(0, REY_SCULPT_SOLE_Y, -.039)
      const leftAnkle = new T.Vector3(-.115, -.81, 0)
      const restSole = leftAnkle.clone().add(sole)
      const originalPoint = new T.Vector3()
      const find = (attribute: T.BufferAttribute, target: T.Vector3) =>
        Array.from({ length: attribute.count }, (_, i) => i)
          .find(i => originalPoint.fromBufferAttribute(attribute, i).distanceToSquared(target) < 1e-10)!
      const soleIndex = find(position, restSole)
      // The distant deck shares this buffer and can sit at tread height.
      // Only vertices driven by the ankle belong to this boot.
      const jointsByVertex = body.geometry.getAttribute('skinIndex')
      const ankle = jointsByVertex.getX(soleIndex)
      let toeIndex = soleIndex
      for (let i = 0; i < position.count; i++) {
        if (jointsByVertex.getX(i) === ankle && Math.abs(position.getY(i) - restSole.y) < .015 &&
            position.getZ(i) < position.getZ(toeIndex)) toeIndex = i
      }
      const toe = new T.Vector3().fromBufferAttribute(position, toeIndex)
      expect(toe.z).toBeLessThan(restSole.z)
      const headOrigin = head ? 0 : .005
      let muzzleIndex = -1
      for (let i = 0; i < facePosition.count; i++) {
        if ((head || facePosition.getY(i) > .65) &&
            (muzzleIndex < 0 || facePosition.getZ(i) < facePosition.getZ(muzzleIndex))) muzzleIndex = i
      }
      const muzzleZ = facePosition.getZ(muzzleIndex)
      // Find the actual distal vertices. Different fingers have different
      // lengths and splay, and the web must stay attached when retuned.
      const fingerTips = level === 0 ? joints.leftArm.fingers.map(finger => {
        const bone = body.skeleton.bones.indexOf(finger)
        let index = -1
        for (let i = 0; i < position.count; i++) {
          if (jointsByVertex.getY(i) === bone && (index < 0 || position.getY(i) < position.getY(index))) index = i
        }
        expect(index).toBeGreaterThanOrEqual(0)
        const knuckle = finger.getWorldPosition(new T.Vector3())
        return { index, knuckle, tip: new T.Vector3().fromBufferAttribute(position, index) }
      }) : []
      params.set(reyBootSize.def.id, 1.2)
      params.set(reyFaceDepth.def.id, 1.2)
      params.set(reyFingerLength.def.id, 1.2)
      joints.leftLeg.ankle.rotation.z = .3
      sculpt.update()
      root.updateMatrixWorld(true)
      const point = new T.Vector3()
      expect(point.fromBufferAttribute(position, toeIndex).y).toBeCloseTo(toe.y, 6)
      expect(point.z).toBeCloseTo(sole.z + (toe.z - sole.z) * 1.2, 6)
      expect(body.localToWorld(body.getVertexPosition(soleIndex, point))
        .distanceTo(joints.leftLeg.ankle.localToWorld(sole.clone()))).toBeLessThan(1e-6)
      expect(facePosition.getZ(muzzleIndex)).toBeCloseTo((muzzleZ - headOrigin) * 1.2 + headOrigin, 6)
      for (const tip of fingerTips) {
        point.fromBufferAttribute(position, tip.index)
        expect(point.distanceTo(tip.knuckle)).toBeGreaterThan(tip.tip.distanceTo(tip.knuckle))
        expect(point.z).toBeCloseTo(tip.tip.z, 6)
      }
      const version = position.version
      sculpt.update()
      expect(position.version).toBe(version)
      controls.forEach(control => params.set(control.def.id, 1))
      sculpt.update()
      expect(position.array).toEqual(originalBody)
      expect(facePosition.array).toEqual(originalFace)
      expect(body.geometry.attributes.normal.array).toEqual(originalNormal)
    } finally {
      sculpt.dispose()
      controls.forEach((control, i) => params.set(control.def.id, originals[i]))
    }
  })

  it.each([[0, 8000, 4], [1, 1750, 1], [2, 500, 1]] as const)(
    'keeps LOD %i inside its triangle and draw budgets and aligned to the ankle pivot',
    (level, triangleLimit, drawLimit) => {
      const { root, joints } = rig()
      const sculpt = buildSculpt(joints, level)
      root.add(sculpt.object)
      try {
        const draws: T.Mesh[] = []
        root.traverseVisible(o => { if (o instanceof T.Mesh) draws.push(o) })
        const triangles = draws.reduce((sum, { geometry: g }) => sum + Math.min(g.index!.count, g.drawRange.count) / 3, 0)
        expect(draws.length).toBeLessThanOrEqual(drawLimit)
        expect(triangles).toBeLessThanOrEqual(triangleLimit)
        const body = draws.find((mesh): mesh is T.SkinnedMesh => mesh instanceof T.SkinnedMesh && mesh.name === 'rey-sculpt-body')!
        const soleY = -.81 + REY_SCULPT_SOLE_Y
        for (const mesh of draws) {
          const g = mesh.geometry
          if (level === 0) {
            const main = { ...g.drawRange }
            // A cascade must not leave the coarse silhouette in the next camera pass.
            Reflect.apply(mesh.onBeforeShadow, mesh, [])
            expect(g.drawRange.start).toBe(main.count)
            expect(g.drawRange.count).toBeGreaterThan(0)
            expect(g.drawRange.count).toBeLessThan(main.count)
            expect(g.drawRange.start + g.drawRange.count).toBe(g.index!.count)
            expect(g.index!.array.every(i => i < g.attributes.position.count)).toBe(true)
            Reflect.apply(mesh.onAfterShadow, mesh, [])
            expect(g.drawRange).toEqual(main)
          }
          expect(g.attributes.position.array.every(Number.isFinite)).toBe(true)
          expect(g.attributes.normal.array.every(Number.isFinite)).toBe(true)
        }

        // Move the whole rig off origin and articulate one ankle. The tread must follow the
        // original ankle, including its local rotation, without the root transform applied twice.
        const position = body.geometry.attributes.position
        const vertex = Array.from({ length: position.count }, (_, i) => i)
          .find(i => position.getX(i) < -.10 && Math.abs(position.getY(i) - soleY) < 1e-6)!
        expect(vertex).toBeDefined()
        const anchor = new T.Vector3().fromBufferAttribute(position, vertex).sub(new T.Vector3(-.115, -.81, 0))
        root.position.set(2, 4, -9)
        root.rotation.y = .6
        joints.leftLeg.hip.rotation.x = .8
        joints.leftLeg.knee.rotation.x = -.4
        joints.leftLeg.ankle.rotation.z = -.2
        sculpt.update()
        root.updateMatrixWorld(true)
        const actual = body.localToWorld(body.getVertexPosition(vertex, new T.Vector3()))
        expect(actual.distanceTo(joints.leftLeg.ankle.localToWorld(anchor))).toBeLessThan(1e-6)

        joints.head.visible = false
        sculpt.update(1)
        if (level !== 0) expect(body.geometry.drawRange.count).toBeLessThan(body.geometry.index!.count)
        else expect(joints.head.children.some(child => child instanceof T.Mesh)).toBe(true)
        sculpt.setVisible(false)
        joints.head.visible = true
        const visibleMeshes: T.Mesh[] = []
        root.traverseVisible(o => { if (o instanceof T.Mesh) visibleMeshes.push(o) })
        expect(visibleMeshes).toEqual([])
        sculpt.setVisible(true)
        sculpt.update(1)
        if (level !== 0) expect(body.geometry.drawRange.count).toBe(body.geometry.index!.count)
        if (level === 2) {
          expect(body.geometry.drawRange.start).toBe(0)
          sculpt.update(0)
          expect(body.geometry.drawRange.start).toBeGreaterThan(0)
          expect(body.geometry.drawRange.start + body.geometry.drawRange.count).toBe(body.geometry.index!.count)
        }

        const palette = mergedSurfaces.get(body.material as T.Material)!
        const colors = palette.map(m => m.color.getHex())
        sculpt.setColors('#c6d3e2', '#39a860', '#b0a5ca')
        expect(palette.map(m => m.color.getHex())).not.toEqual(colors)
        expect(palette.filter(m => m.emissiveIntensity > 1).map(m => m.emissive.getHex()))
          .toEqual([0xffac31, 0xe98412, 0x68dfff])
      } finally {
        sculpt.dispose()
      }
      expect(sculpt.object.parent).toBeNull()
      expect(joints.head.getObjectByName('rey-sculpt-head')).toBeUndefined()
    })
})
