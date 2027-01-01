import { expect, it, onTestFinished } from 'vitest'
import { Mesh, SkinnedMesh, Vector3 } from 'three/webgpu'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { PALM } from '../../src/vehicles/rey/axialGrapple'

const pose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function rider() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  rig.object.position.set(3, 1, -7)
  rig.object.rotation.set(.04, .75, -.025)
  rig.setGrappleEquipped(true)
  const barrel = rig.object.getObjectByName('rey-grapple')!
  const rail = barrel.getObjectByName('rey-grapple-brace')!
  const palm = (side: number) => (side > 0 ? rig.rightArm : rig.leftArm).wrist.localToWorld(PALM.clone())
  const tick = (anchor: Vector3, load: number, p = pose) => {
    rig.update(p)
    rig.setGrappleLoad(load)
    const tip = rig.getGrappleMuzzleWorld(new Vector3(), anchor)
    const axis = tip.clone().sub(palm(1)).normalize()
    expect(axis.dot(anchor.clone().sub(tip).normalize())).toBeGreaterThan(.99999)
    expect(palm(1).distanceTo(barrel.getWorldPosition(new Vector3()))).toBeLessThan(1e-6)
    return palm(-1).distanceTo(rail.getWorldPosition(new Vector3()))
  }
  return { rig, barrel, rail, palm, tick }
}

it('keeps a single line from the rear palm through the muzzle to a moving hook and tether', () => {
  const { rig, tick, palm, barrel } = rider()
  rig.update(pose)
  expect(palm(1).distanceTo(barrel.getWorldPosition(new Vector3()))).toBeLessThan(1e-6)
  const hook = rig.object.localToWorld(new Vector3(.1, 1, -15))
  const start = rig.getGrappleMuzzleWorld(new Vector3(), hook)
  for (let i = 1; i <= 20; i++) tick(start.clone().lerp(hook, i / 20), 0, { ...pose, grounded: false })
  for (let i = 0; i < 72; i++) {
    const a = Math.PI * i / 36
    tick(rig.object.localToWorld(new Vector3(3 * Math.sin(a), 4 * Math.cos(a), -2)), 2)
  }
  const out = new Vector3()
  for (const target of [palm(1), new Vector3(NaN, 1, 1), rig.rightArm.shoulder.getWorldPosition(out.clone())]) {
    expect(Number.isFinite(rig.getGrappleMuzzleWorld(out, target).lengthSq())).toBe(true)
  }
})

it.each([[0, 18, 0, .6], [0, .4, -24, 2], [1, 12, -10, 1.6]])(
  'braces against a loaded anchor at (%i, %i, %i) and eases back to balance', (x, y, z, load) => {
    const { rig, tick, palm, rail } = rider()
    const anchor = rig.object.localToWorld(new Vector3(x, y, z))
    const lateral = rig.object.localToWorld(new Vector3(20, .5, -3))
    const atRest = tick(anchor, 0)
    const initial = palm(-1)
    expect(atRest).toBeGreaterThan(.1)
    for (let i = 0; i < 25; i++) {
      const gap = tick(anchor, load)
      if (i === 6) expect(gap).toBeGreaterThan(.001)
      if (i > 16) expect(gap).toBeLessThan(.001)
    }
    // Verify the actual skinned support pads wrap the rail, even though
    // the final arm solve happens after the ordinary character update.
    const body = rig.object.getObjectByName('rey-sculpt-body') as SkinnedMesh
    rig.object.updateMatrixWorld(true)
    const hand = body.skeleton.bones.findIndex(b => b.matrix.elements[13] === rig.leftArm.wrist.position.y)
    const { skinIndex } = body.geometry.attributes
    const contacts = new Set<number>()
    const v = new Vector3()
    for (let i = 0; i < skinIndex.count; i++) {
      if (skinIndex.getX(i) !== hand) continue
      rail.worldToLocal(body.localToWorld(body.getVertexPosition(i, v)))
      if (Math.abs(v.x) < .04 && Math.hypot(v.y, v.z) < .018 && Math.abs(v.z) > .009) contacts.add(Math.sign(v.z))
    }
    expect(contacts.size).toBe(2)
    const held = palm(-1)
    tick(lateral, .05)
    expect(palm(-1).distanceTo(held)).toBeLessThan(.25)
    for (let i = 0; i < 24; i++) tick(lateral, 2)
    expect(palm(-1).distanceTo(initial)).toBeLessThan(.06)
    for (let i = 0; i < 20; i++) tick(anchor, load)
    const before = palm(-1)
    rig.setGrappleEquipped(false)
    rig.update(pose)
    expect(palm(-1).distanceTo(before)).toBeLessThan(.1)
    for (let i = 0; i < 24; i++) rig.update(pose)
    expect(palm(-1).distanceTo(initial)).toBeLessThan(.06)
  })

it('aims from the corrected palm throughout a short line brace', () => {
  const { rig, tick } = rider()
  for (const degrees of [0, 30, 60, 75, 90]) {
    const a = degrees * Math.PI / 180
    const at = rig.object.localToWorld(new Vector3(.15, .4 + 1.5 * Math.sin(a), -1.5 * Math.cos(a)))
    for (let i = 0; i < 16; i++) tick(at, 2.1, { ...pose, reset: i === 0 })
  }
})

it('keeps the support rail within reach while a moving board banks under the rider', () => {
  const { rig, tick } = rider()
  const target = rig.object.localToWorld(new Vector3(.2, 3, -25))
  for (let i = 0; i < 60; i++) {
    const bankRad = .38 * Math.sin(i / 12)
    const gap = tick(target, 2.4, { ...pose, speed: 14, forwardSpeed: 14, boardActive: true,
      boardBlend: 1, bankRad, towed: true, towDirection: target.clone().sub(rig.object.position).normalize() })
    if (i > 16) expect(gap).toBeLessThan(.001)
  }
})

it('reuses the one covered opaque draw and releases its geometry and material once', () => {
  const rig = new ReyRig()
  const barrel = rig.object.getObjectByName('rey-grapple')!
  const draws: Mesh[] = []
  rig.drawCoveredParts(() => barrel.traverseVisible(o => { if (o instanceof Mesh) draws.push(o) }))
  expect(draws).toHaveLength(1)
  const { geometry, material } = draws[0]
  if (Array.isArray(material)) throw new Error('Grapple requires multiple draws')
  expect(material.transparent).toBe(false)
  let meshes = 0, materials = 0
  geometry.addEventListener('dispose', () => meshes++)
  material.addEventListener('dispose', () => materials++)
  rig.setGrappleEquipped(true)
  for (const level of [0, 1, 2, 0] as const) {
    rig.setDetail(level)
    rig.update(pose)
    rig.getGrappleMuzzleWorld(new Vector3(), new Vector3(0, 8, -4))
    expect(barrel.visible).toBe(level !== 2)
    expect(draws[0].geometry).toBe(geometry)
    expect(draws[0].material).toBe(material)
  }
  rig.dispose()
  expect([meshes, materials]).toEqual([1, 1])
})
