import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { buildSculpt, REY_SCULPT_SOLE_Y, type ReySculptJoints } from '../../src/vehicles/rey/sculpt'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'

function rig() {
  const root = new T.Group()
  const joint = (parent: T.Group, x: number, y: number, z = 0) => {
    const group = new T.Group()
    group.position.set(x, y, z)
    parent.add(group)
    return group
  }
  const pelvis = joint(root, 0, -.02)
  const torso = joint(pelvis, 0, .08)
  const head = joint(torso, 0, .52, .005)
  const leg = (side: number) => {
    const hip = joint(pelvis, side * .115, -.05)
    const knee = joint(hip, 0, -.38)
    return { hip, knee, ankle: joint(knee, 0, -.36) }
  }
  const arm = (side: number) => {
    const shoulder = joint(torso, side * .23, .38, .005)
    return { shoulder, elbow: joint(shoulder, 0, -.26) }
  }
  const boardAnchor = joint(root, 0, -.94)
  const joints: ReySculptJoints = { pelvis, torso, head, boardAnchor, leftLeg: leg(-1), rightLeg: leg(1),
    leftArm: arm(-1), rightArm: arm(1) }
  return { root, joints }
}

describe('Rey sculpt', () => {
  it.each([[0, 8000, 4], [1, 1750, 1], [2, 500, 1]] as const)(
    'keeps LOD %i inside its triangle and draw budgets and aligned to the ankle pivot',
    (level, triangleLimit, drawLimit) => {
      const { root, joints } = rig()
      const sculpt = buildSculpt(joints, level)
      root.add(sculpt.object)
      try {
        const draws: T.Mesh[] = []
        root.traverseVisible(o => { if (o instanceof T.Mesh) draws.push(o) })
        const triangles = draws.reduce((sum, mesh) => sum + mesh.geometry.index!.count / 3, 0)
        expect(draws.length).toBeLessThanOrEqual(drawLimit)
        expect(triangles).toBeLessThanOrEqual(triangleLimit)
        const body = draws.find((mesh): mesh is T.SkinnedMesh => mesh instanceof T.SkinnedMesh)!
        const soleY = -.81 + REY_SCULPT_SOLE_Y
        for (const mesh of draws) {
          const g = mesh.geometry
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
      expect(joints.head.children).toHaveLength(0)
    })
})
