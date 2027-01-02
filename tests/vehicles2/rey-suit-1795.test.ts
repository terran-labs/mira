import { expect, it, onTestFinished } from 'vitest'
import { type BufferGeometry, type Material, Mesh, SkinnedMesh, Vector3 } from 'three/webgpu'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { plateDepth } from '../../src/vehicles/rey/sculptGeometry'
import { farTail, torsoForms } from '../../src/vehicles/rey/sculptForms'
import { GliderPose, gliderGrip } from '../../src/vehicles/rey/boardGlider'

const idle: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}
const run = { ...idle, speed: 10, forwardSpeed: 10 }
const board = { ...run, boardBlend: 1, boardActive: true, steer: .85, bankRad: .38, lateralSpeed: 3 }

function rider() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  const body = rig.object.getObjectByName('rey-sculpt-body') as SkinnedMesh
  return { rig, body }
}

it('carries the hip width through the thighs and calves without a projecting seat', () => {
  const { body } = rider()
  const { position, skinIndex } = body.geometry.attributes
  // Measure the drawn outlines relative to the pivots, excluding the waist seam,
  // kneecaps and boots. A spherical seat above two pencil legs fails both ratios.
  const root = body.skeleton.bones[0]
  const leg = root.children.find(b => b.position.x > 0 || b.matrix.elements[12] > 0)!
  const width = (joint: typeof leg, bottom: number, top: number) => {
    const bone = body.skeleton.bones.indexOf(joint as typeof root)
    const origin = new Vector3().setFromMatrixPosition(joint.matrixWorld)
    let min = Infinity, max = -Infinity
    for (let i = 0; i < position.count; i++) {
      const y = position.getY(i) - origin.y
      if (skinIndex.getX(i) !== bone || y < bottom || y > top) continue
      min = Math.min(min, position.getX(i))
      max = Math.max(max, position.getX(i))
    }
    expect(Number.isFinite(max - min)).toBe(true)
    return max - min
  }
  const hips = width(root, -.12, 0)
  const thigh = width(leg, -.25, -.085)
  const calf = width(leg.children[0], -.18, -.08)
  expect(2 * thigh).toBeGreaterThan(hips)
  expect(2 * calf).toBeGreaterThan(.85 * hips)
  expect(calf / thigh).toBeGreaterThan(.75)
})

it('has one smooth convex rear skull from the nape over the crown', () => {
  const { rig } = rider()
  const { position, normal } = (rig.head.getObjectByName('rey-sculpt-head') as Mesh).geometry.attributes
  const rows = new Map<number, number>()
  const n = new Vector3(), prev = new Vector3()
  for (let i = 0; i < position.count; i++) {
    if (Math.abs(position.getX(i)) < 1e-6 && position.getZ(i) > 0 && position.getY(i) > .10) rows.set(position.getY(i), i)
  }
  expect(rows.size).toBeGreaterThan(8)
  let y0 = 0, z0 = 0, gradient = Infinity
  for (const [y, i] of [...rows].sort(([a], [b]) => a - b)) {
    const z = position.getZ(i)
    n.fromBufferAttribute(normal, i)
    expect(n.length()).toBeCloseTo(1, 5)
    if (y0) {
      const slope = (z - z0) / (y - y0)
      expect(slope).toBeLessThan(gradient + 1e-4)
      expect(n.dot(prev)).toBeGreaterThan(.88)
      gradient = slope
    }
    prev.copy(n)
    y0 = y
    z0 = z
  }
  expect(gradient).toBeLessThan(0)
})

it.each([0, 1] as const)('keeps the chest lights visible after packing at detail %i', level => {
  const { rig } = rider()
  const plates: BufferGeometry[] = [], lights: BufferGeometry[] = []
  // The packer moves vertices into the bind pose as soon as it receives
  // them. A second projection against a moved plate buries the light.
  rig.torso.updateMatrix()
  torsoForms((surface, g) => {
    g.applyMatrix4(rig.torso.matrix)
    if (surface === 'enamel') plates.push(g)
    if (surface === 'amber' || surface === 'cyan') lights.push(g)
    onTestFinished(() => g.dispose())
  }, level)
  const sides = new Set<number>()
  const center = new Vector3(), vertex = new Vector3()
  for (const light of lights) {
    const p = light.attributes.position, index = light.index!
    for (let i = 0; i < index.count; i += 3) {
      center.set(0, 0, 0)
      for (let j = 0; j < 3; j++) center.add(vertex.fromBufferAttribute(p, index.getX(i + j)))
      const { x, y, z } = center.divideScalar(3)
      // Exclude the cylindrical neck ring and the recessed central lens.
      if (Math.abs(x) < .06 || y > rig.torso.position.y + .40) continue
      const depth = Math.min(...plates.map(plate => plateDepth(plate, x, y) ?? Infinity))
      expect(Number.isFinite(depth)).toBe(true)
      expect(z).toBeLessThan(depth)
      sides.add(Math.sign(x))
    }
  }
  expect(sides.size).toBe(2)
})

it('joins the distant fabric sleeve to a longer exposed tail', () => {
  const lengths: number[] = []
  const rims: Vector3[] = []
  farTail((surface, geometry) => {
    expect(surface).toBe(lengths.length ? 'skin' : 'suit')
    const p = geometry.attributes.position
    const sides = geometry.userData.reyRingSize
    const centres: Vector3[] = []
    for (let i = 0; i < p.count; i += sides) {
      const center = new Vector3()
      for (let j = 0; j < sides; j++) center.add(new Vector3().fromBufferAttribute(p, i + j))
      centres.push(center.divideScalar(sides))
    }
    // The pole hidden inside the pelvis precedes the actual root.
    if (surface === 'suit') centres.shift()
    rims.push(surface === 'suit' ? centres[centres.length - 1] : centres[0])
    lengths.push(centres.slice(1).reduce((sum, c, i) => sum + c.distanceTo(centres[i]), 0))
    geometry.dispose()
  })
  expect(rims[0].distanceTo(rims[1])).toBeLessThan(1e-6)
  expect(lengths[0]).toBeGreaterThan(0)
  expect(lengths[0]).toBeLessThan(lengths[1])
})

it.each([0, 1] as const)('keeps one short fabric sleeve and a closed tail at detail %i', level => {
  const { rig } = rider()
  rig.setDetail(level)
  rig.setColors('#fffaff', '#49e6ff', '#68757a', '#16fc19')
  const mesh = rig.object.children.find(o => o.visible && o.name === 'rey-drape') as Mesh
  const { position: p, color, normal } = mesh.geometry.attributes
  const index = mesh.geometry.index!, start = index.getX(index.count - 3)
  const sides = index.getX(index.count - 2) - start + 1
  const rings = (p.count - 1 - start) / sides
  const cuff = Array.from({ length: rings }, (_, i) => i).find(i => color.getY(start + i * sides) > 2 * color.getX(start + i * sides))!
  expect(cuff).toBeGreaterThan(1)
  for (let i = start; i < start + cuff * sides; i++) {
    expect(color.getX(i)).toBe(color.getX(start))
    expect(color.getY(i)).toBe(color.getY(start))
    expect(color.getZ(i)).toBe(color.getZ(start))
  }
  for (let i = start + cuff * sides; i < p.count; i++) expect(color.getY(i)).toBeGreaterThan(2 * color.getX(i))
  // Every tail edge including the skin transition must have two incident
  // triangles. Testing coordinates alone would miss two coincident open rims.
  const edges = new Map<number, number>()
  for (let i = 0; i < index.count; i += 3) {
    if (index.getX(i) < start) continue
    for (let j = 0; j < 3; j++) {
      const a = index.getX(i + j), b = index.getX(i + (j + 1) % 3)
      const key = Math.min(a, b) * p.count + Math.max(a, b)
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
  }
  expect(new Set(edges.values())).toEqual(new Set([2]))
  const point = new Vector3(), centres = Array.from({ length: rings + 1 }, () => new Vector3())
  const axis = new Vector3(), edge = new Vector3()
  let rest: Vector3 | undefined, movement = 0, minAdvance = Infinity
  for (const pose of [idle, run, board, { ...run, glideBlend: .4, grounded: false },
    { ...idle, crouch: 1 }, { ...idle, hearth: 1 }]) {
    for (let frame = 0; frame < 20; frame++) {
      rig.update(pose)
      expect(p.array.every(Number.isFinite) && normal.array.every(Number.isFinite)).toBe(true)
      let length = 0, covered = 0
      for (let i = 0; i <= rings; i++) {
        const count = i < rings ? sides : 1
        const c = centres[i].set(0, 0, 0)
        for (let j = 0; j < count; j++) c.add(point.fromBufferAttribute(p, start + i * sides + j))
        c.divideScalar(count)
        if (i) length += c.distanceTo(centres[i - 1])
        if (i === cuff) covered = length
        // A closed mesh can still fold inside out on the inner bend.
        // Follow each longitudinal edge through the root sleeve.
        if (i > 0 && i <= cuff) {
          axis.subVectors(c, centres[i - 1]).normalize()
          for (let j = 0; j < sides; j++) {
            const v = start + i * sides + j
            edge.fromBufferAttribute(p, v).sub(point.fromBufferAttribute(p, v - sides))
            minAdvance = Math.min(minAdvance, edge.dot(axis))
          }
        }
      }
      expect(covered).toBeGreaterThan(0)
      expect(covered).toBeLessThan(length - covered)
      const relative = point.subVectors(centres[cuff], centres[0])
      rest ??= relative.clone()
      movement = Math.max(movement, relative.distanceTo(rest))
    }
  }
  expect(minAdvance).toBeGreaterThan(0)
  expect(movement).toBeGreaterThan(.1)
})

it.each([0, 1] as const)('uses the selected skin across both whole hands at detail %i', level => {
  const { rig } = rider()
  rig.setDetail(level)
  rig.setColors('#1768b4', '#49e6ff', undefined, '#c36524')
  const body = rig.object.getObjectByName('rey-sculpt-' + level)!.getObjectByName('rey-sculpt-body') as SkinnedMesh
  const { skinIndex, surfaceId } = body.geometry.attributes
  const palette = mergedSurfaces.get(body.material as Material)!
  const wrist = rig.rightArm.wrist.position.y
  const hands = new Set<number>()
  for (let i = 0; i < skinIndex.count; i++) {
    const bone = skinIndex.getX(i)
    if (body.skeleton.bones[bone].matrix.elements[13] !== wrist) continue
    hands.add(bone)
    expect(palette[surfaceId.getX(i)].color.getHexString()).toBe('c36524')
  }
  expect(hands.size).toBe(2)
})

it('seats the handle inside the drawn fingers through a late aim solve and docks it clear of both rails', () => {
  const { rig, body } = rider()
  const gun = rig.object.getObjectByName('rey-grapple')!
  const { wrist } = rig.rightArm
  const { position, skinIndex } = body.geometry.attributes
  const bones = body.skeleton.bones
  const z = new Vector3(0, 0, 1)
  const hand = bones.findIndex(b => b.matrix.elements[13] === wrist.position.y && b.matrixWorld.elements[12] > 0)
  expect(hand).toBeGreaterThan(0)
  const vertices = Array.from({ length: position.count }, (_, i) => i).filter(i => skinIndex.getX(i) === hand)
  const v = new Vector3(), origin = new Vector3(), target = new Vector3(3, 4, -25)
  rig.object.position.set(1, 2, -1)
  rig.object.rotation.y = .58
  rig.setGrappleEquipped(true)
  const check = () => {
    rig.object.updateMatrixWorld(true)
    expect(gun.visible).toBe(true)
    expect(wrist.worldToLocal(gun.getWorldPosition(origin)).distanceTo(v.set(0, -.044, -.040))).toBeLessThan(1e-6)
    // Measure the posed *skin*, not just the transform of the gun. The
    // handle must touch pads on both sides and run under the curled tips.
    const contacts = new Set<string>()
    for (const i of vertices) {
      // Measure along the handle, which slopes 45 degrees through the bore.
      gun.worldToLocal(body.localToWorld(body.getVertexPosition(i, v))).applyAxisAngle(z, Math.PI / 4)
      expect(Number.isFinite(v.lengthSq())).toBe(true)
      if (Math.abs(v.x) > .042 || Math.hypot(v.y, v.z) > .017) continue
      if (v.z > .010) contacts.add('palm')
      if (v.y < -.010) contacts.add('pads')
      if (v.z < -.010) contacts.add('tips')
    }
    expect(contacts).toEqual(new Set(['palm', 'pads', 'tips']))
  }
  for (const pose of [idle, run, board]) {
    rig.update(pose)
    check()
    const muzzle = rig.getGrappleMuzzleWorld(new Vector3(), target)
    check()
    expect(v.set(0, -1, 0).transformDirection(gun.matrixWorld).dot(origin.subVectors(target, muzzle).normalize())).toBeGreaterThan(.9999)
  }
  const wing = new GliderPose()
  wing.blend = 1
  rig.setGrip(wing.grip, wing.grip)
  rig.update({ ...run, grounded: false, glideBlend: .38, glider: { deployed: true, swing: 1, bankRad: .2, pitchRad: .12 },
    overlay: () => wing.apply(rig, .12) })
  rig.getGrappleMuzzleWorld(v, target)
  expect(gun.parent?.parent).toBe(rig.pelvis)
  expect(gun.visible).toBe(true)
  for (const side of [-1, 1] as const) {
    const arm = side < 0 ? rig.leftArm : rig.rightArm
    rig.boardAnchor.worldToLocal(arm.wrist.getWorldPosition(v))
    expect(v.distanceTo(gliderGrip(side, origin))).toBeLessThan(.02)
  }
  rig.setGrip(0, 0)
  rig.update(idle)
  check()
  rig.setGrappleEquipped(false)
  expect(gun.visible).toBe(false)
})
