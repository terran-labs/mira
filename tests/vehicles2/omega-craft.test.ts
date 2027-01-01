/**
 * The Omega's body, its sky roof and its gecko driver (issue 451), what must stay true:
 *
 *  - Everything is finite geometry within its triangle budget, in a handful of draws, with no
 *    texture: a non-finite vertex is a hole in the world, and an unbounded count is a slow phone.
 *  - The roof is four separate panels that are all there when closed and all gone when open.
 *  - The nose spells O M E G A, read from the front.
 *  - The driver sits in the cabin, ahead of its seat back and under the roof, and the first-person
 *    eye is clear of its head.
 *  - Dispose frees every geometry and material, and the warm-up shows every panel.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { DEFAULT_SKIN } from '../../shared/protocol'
import { GECKO, GeckoDriver } from '../../src/vehicles/drivers/GeckoDriver'
import { Batch, craftMaterial } from '../../src/vehicles/omega/craftKit'
import { OMEGA, OMEGA_EYE, OMEGA_LETTERS, OMEGA_SEAT, OMEGA_WORD, OmegaBody, omegaAxles } from '../../src/vehicles/omega/omegaBody'
import { ROOF_PANELS, roofPanelPose, type RoofOpening } from '../../src/vehicles/omega/omegaRoof'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'

const meshes = (root: T.Object3D) => { const out: T.Mesh[] = []; root.traverse(o => { if (o instanceof T.Mesh) out.push(o) }); return out }
function finite(root: T.Object3D) {
  for (const mesh of meshes(root)) for (const name of ['position', 'normal']) {
    const a = mesh.geometry.attributes[name]
    expect(a, `${mesh.name} ${name}`).toBeDefined()
    expect(Array.from(a.array).every(Number.isFinite), `${mesh.name} ${name}`).toBe(true)
    expect(a.count % 3, mesh.name).toBe(0)
  }
}
/** The box round what is shown under an object: a hidden group (a distant build) is left out. */
const box = (root: T.Object3D) => {
  root.updateMatrixWorld(true)
  const out = new T.Box3()
  const walk = (o: T.Object3D) => { if (!o.visible) return; if (o instanceof T.Mesh) { o.geometry.computeBoundingBox(); out.union(o.geometry.boundingBox!.clone().applyMatrix4(o.matrixWorld)) } for (const c of o.children) walk(c) }
  walk(root)
  return out
}
const ROLES = ['paint', 'accent', 'chrome', 'frame', 'canopy', 'glass', 'glow', 'tyre', 'track', 'lamp', 'trim']
/** Every surface a craft was built from, by its material's name: merged draws carry the materials they were merged from. */
function surfaces(root: T.Object3D): Map<string, T.MeshStandardMaterial> {
  const out = new Map<string, T.MeshStandardMaterial>()
  for (const mesh of meshes(root)) {
    const material = mesh.material as T.Material
    for (const m of mergedSurfaces.get(material) ?? [material as T.MeshStandardMaterial]) out.set(m.name, m)
  }
  return out
}
/** Draws: one a mesh that is shown (a hidden group hides what is under it, as the distant builds are until used). */
const draws = (root: T.Object3D) => {
  let n = 0
  const walk = (o: T.Object3D) => { if (!o.visible) return; if (o instanceof T.Mesh) n++; for (const child of o.children) walk(child) }
  walk(root)
  return n
}

describe('the gecko driver', () => {
  it('is finite geometry within its budget, in few draws, with no texture', () => {
    const gecko = new GeckoDriver()
    finite(gecko.object)
    expect(gecko.triangles).toBeGreaterThanOrEqual(2500); expect(gecko.triangles).toBeLessThanOrEqual(4500)
    // The body, the head, the hands and the cape: one draw each.
    expect(draws(gecko.object)).toBe(4)
    for (const m of surfaces(gecko.object).values()) {
      expect(ROLES).toContain(roleOf(m))
      for (const map of [m.map, m.normalMap, m.emissiveMap, m.roughnessMap, m.alphaMap]) expect(map).toBeNull()
    }
    for (const mesh of meshes(gecko.object)) expect((mesh.geometry.attributes.position as T.BufferAttribute).usage).toBe(T.StaticDrawUsage)
    // The parts that move are their own draws, so they can.
    for (const part of [gecko.head, gecko.hands, gecko.cape]) expect(draws(part)).toBe(1)
    gecko.dispose()
  })

  it('has no underwater rebreather (Omega auto-seals its cabin underwater instead, #451)', () => {
    const gecko = new GeckoDriver()
    expect(gecko.object.getObjectByName('gecko-breather')).toBeUndefined()
    gecko.dispose()
  })

  it('has what the reference shows: lit amber core, lit cyan halo, blue eyes with catchlights, a cape', () => {
    const gecko = new GeckoDriver(), named = surfaces(gecko.object)
    for (const name of ['skin', 'suit', 'seam', 'core', 'halo', 'eye', 'dark', 'catchlight', 'cape']) expect(named.has(name), name).toBe(true)
    // Lit trim keeps its own colour: a lamp, not the shared accent-hued glow.
    for (const name of ['core', 'halo', 'catchlight']) { expect(named.get(name)!.emissiveIntensity).toBeGreaterThan(1); expect(roleOf(named.get(name)!)).toBe('lamp') }
    const hue = (m: T.MeshStandardMaterial) => m.color.getHSL({ h: 0, s: 0, l: 0 })
    // Orange skin, blue eyes, amber core, cyan halo.
    expect('#' + named.get('skin')!.color.getHexString()).toBe(DEFAULT_SKIN)
    expect(hue(named.get('eye')!).h).toBeGreaterThan(0.58); expect(hue(named.get('eye')!).h).toBeLessThan(0.68)
    expect(named.get('halo')!.emissive.b).toBeGreaterThan(named.get('halo')!.emissive.r)
    expect(named.get('core')!.emissive.r).toBeGreaterThan(named.get('core')!.emissive.b)
    expect(named.get('eye')!.roughness).toBeLessThan(0.2)
    // The cape hangs behind the shoulders and below them.
    const cape = box(gecko.cape)
    expect(cape.max.z).toBeGreaterThan(0.1); expect(cape.min.y).toBeLessThan(0.1)
    gecko.dispose()
  })

  it('looks into a corner, turns the wheel with its hands, and its cape trails and settles', () => {
    const gecko = new GeckoDriver()
    for (let i = 0; i < 120; i++) gecko.update(1, 0, 1 / 60)
    const right = { ...gecko.pose }
    expect(right.head).toBeLessThan(-0.2); expect(right.wheel).toBeLessThan(-0.8)
    expect(gecko.head.rotation.y).toBeCloseTo(right.head, 9)
    for (let i = 0; i < 120; i++) gecko.update(-1, 0, 1 / 60)
    expect(gecko.pose.head).toBeGreaterThan(0.2); expect(gecko.pose.wheel).toBeGreaterThan(0.8)
    // Subtle: the head never turns as far as the wheel.
    expect(Math.abs(gecko.pose.head)).toBeLessThan(0.5)
    // Hard acceleration swings the cape back; at rest it comes back to hanging.
    for (let i = 0; i < 180; i++) gecko.update(0, 1, 1 / 60)
    expect(gecko.pose.cape).toBeGreaterThan(0.15)
    for (let i = 0; i < 600; i++) gecko.update(0, 0, 1 / 60)
    expect(Math.abs(gecko.pose.cape)).toBeLessThan(0.01); expect(Math.abs(gecko.pose.head)).toBeLessThan(0.01)
    gecko.dispose()
  })

  it('stays finite and bounded whatever it is given', () => {
    const gecko = new GeckoDriver()
    for (const [s, a, dt, bump] of [[Number.NaN, 0, 0.016, 0], [9, -9, 5, 40], [0, Infinity, -1, Number.NaN], [1, 1, Number.NaN, 1], [-1, 1, 0.016, -Infinity]] as const) {
      for (let i = 0; i < 30; i++) gecko.update(s, a, dt, bump)
      for (const v of Object.values(gecko.pose)) { expect(Number.isFinite(v)).toBe(true); expect(Math.abs(v)).toBeLessThan(1.3) }
    }
    gecko.dispose()
  })
})

describe('the Omega', () => {
  it('is finite geometry within its budget, about 5 m by 2.2 m, clear of the ground', () => {
    const omega = new OmegaBody()
    finite(omega.object)
    expect(omega.triangles).toBeLessThanOrEqual(12000)
    // Twelve draws with the driver in and the roof on: body, glass, letters, wheel, the driver's four, the roof's four.
    expect(draws(omega.object)).toBeLessThanOrEqual(12)
    expect(draws(omega.driver.object)).toBe(4); expect(draws(omega.roof.object)).toBe(4)
    const size = box(omega.object).getSize(new T.Vector3()), low = box(omega.object).min.y
    expect(size.z).toBeGreaterThan(4.9); expect(size.z).toBeLessThan(5.6)
    expect(size.x).toBeGreaterThan(2.1); expect(size.x).toBeLessThan(2.6)
    // The body alone, sills to roof: its road wheels are the vehicle's (omegaWheels.ts), not the body's.
    expect(size.y).toBeGreaterThan(1.5); expect(size.y).toBeLessThan(2.2)
    // Nothing of the body hangs as low as the ground the wheels stand on: it has clearance.
    expect(low).toBeGreaterThan(OMEGA.groundY + 0.3)
    for (const m of surfaces(omega.object).values()) { expect(m.map).toBeNull(); expect(m.normalMap).toBeNull(); expect(ROLES).toContain(roleOf(m)) }
    // The distant builds (PATTERN.md rule 4): at most 2,500 triangles in 3 draws, then at most 500 in 1.
    const shown = () => { let n = 0; const walk = (o: T.Object3D) => { if (!o.visible) return; if (o instanceof T.Mesh) n += o.geometry.attributes.position.count / 3; for (const c of o.children) walk(c) }; walk(omega.object); return n }
    omega.setLevel(1)
    expect(draws(omega.object)).toBeLessThanOrEqual(3); expect(shown()).toBeLessThanOrEqual(2500); expect(shown()).toBeGreaterThan(300)
    omega.setLevel(2)
    expect(draws(omega.object)).toBe(1); expect(shown()).toBeLessThanOrEqual(500); expect(shown()).toBeGreaterThan(50)
    omega.setLevel(0)
    expect(draws(omega.object)).toBeLessThanOrEqual(12)
    omega.dispose()
  })

  it('is satin blue with dark trim', () => {
    const omega = new OmegaBody(), paint = surfaces(omega.object).get('paint')!
    expect(roleOf(paint)).toBe('paint')
    expect(paint.color.b).toBeGreaterThan(paint.color.r * 2); expect(paint.roughness).toBeGreaterThan(0.6)
    const custom = new OmegaBody({ paint: 0x882211 })
    expect(surfaces(custom.object).get('paint')!.color.getHex()).toBe(0x882211)
    // Dark trim, steel skid plates, tailgate spare (lod-tyre on merged body), lamps front and rear: all there.
    for (const name of ['trim', 'steel', 'lod-tyre', 'lamp', 'tail', 'seat', 'glass', 'hook']) expect(surfaces(omega.object).has(name), name).toBe(true)
    expect(roleOf(omega.glbMaterial('tyre')!)).toBe('tyre')
    omega.dispose(); custom.dispose()
  })

  it('as a 6x6 is longer by its stretch, behind the cabin, with a third axle', () => {
    const four = new OmegaBody(), six = new OmegaBody({ is6x6: true })
    finite(six.object)
    expect(omegaAxles(false)).toHaveLength(2); expect(omegaAxles(true)).toHaveLength(3)
    expect(six.rear - four.rear).toBeCloseTo(OMEGA.stretch, 9); expect(six.front).toBe(four.front)
    expect(box(six.object).getSize(new T.Vector3()).z - box(four.object).getSize(new T.Vector3()).z).toBeCloseTo(OMEGA.stretch, 2)
    expect(six.triangles).toBeGreaterThan(four.triangles); expect(six.triangles).toBeLessThanOrEqual(12000)
    // The same draws as the 4x4: a longer body is not more of them.
    expect(draws(six.object)).toBe(draws(four.object))
    // The last axle is under the body, not beyond it.
    expect(omegaAxles(true)[2] + OMEGA.wheelRadius).toBeLessThan(six.rear)
    four.dispose(); six.dispose()
  })

  it('spells O M E G A across its nose in lit blocks, read from the front', () => {
    const omega = new OmegaBody()
    expect(omega.lightbar.name).toBe('omega-lightbar')
    const lamp = omega.lightbar.material as T.MeshStandardMaterial
    expect(roleOf(lamp)).toBe('lamp'); expect(lamp.emissive.r * lamp.emissiveIntensity).toBeGreaterThan(1)
    expect(OMEGA_WORD).toBe('OMEGA')
    const cells = [...OMEGA_WORD].reduce((sum, letter) => sum + OMEGA_LETTERS[letter].join('').split('#').length - 1, 0)
    // A box a lit cell: 12 triangles each.
    expect(omega.lightbar.geometry.attributes.position.count / 3).toBe(cells * 12)
    for (const letter of OMEGA_WORD) { expect(OMEGA_LETTERS[letter]).toHaveLength(5); expect(new Set(OMEGA_LETTERS[letter].map(r => r.length)).size).toBe(1) }
    // On the nose, proud of it, and centred.
    const bar = box(omega.lightbar)
    expect(bar.min.z).toBeLessThan(omega.front); expect(bar.max.z).toBeLessThan(omega.front + 0.05)
    expect(bar.min.x + bar.max.x).toBeCloseTo(0, 2)
    expect(bar.max.x - bar.min.x).toBeGreaterThan(0.9)
    // Read from the front (looking along +z, the viewer's left is +x): the O's column is at the +x end, the A's at the -x end.
    const p = omega.lightbar.geometry.attributes.position, first = new Set<number>(), last = new Set<number>()
    const perLetter = [...OMEGA_WORD].map(letter => (OMEGA_LETTERS[letter].join('').split('#').length - 1) * 36)
    for (let i = 0; i < perLetter[0]; i++) first.add(Math.round(p.getX(i) * 100))
    for (let i = p.count - perLetter[4]; i < p.count; i++) last.add(Math.round(p.getX(i) * 100))
    expect(Math.min(...first)).toBeGreaterThan(Math.max(...last))
    omega.dispose()
  })

  it('seats the gecko in the cabin: ahead of its seat back, under the roof, with the first-person eye at its head', () => {
    const omega = new OmegaBody()
    expect(omega.driver.object.parent).toBe(omega.object)
    const body = box(omega.object), head = box(omega.driver.head), driver = box(omega.driver.object)
    const seatBack = OMEGA_SEAT[2] + 0.18
    // Its head and body are inside the body's sides, and its head is under the roof with room to spare.
    expect(driver.min.x).toBeGreaterThan(body.min.x + 0.2); expect(driver.max.x).toBeLessThan(body.max.x - 0.2)
    expect(head.max.y).toBeLessThan(body.max.y - 0.08)
    expect(head.max.z).toBeLessThan(seatBack + 0.12)
    expect(OMEGA_SEAT[1] + GECKO.top).toBeCloseTo(head.max.y, 1)
    // The eye is the driver's own: at his head, on his side, behind the screen. The ride camera hides him (hideInRide).
    const eye = new T.Vector3(...OMEGA_EYE)
    expect(head.distanceToPoint(eye)).toBeLessThan(0.3)
    expect(eye.z).toBeGreaterThan(omega.front + 1.52)
    expect(Math.sign(eye.x)).toBe(Math.sign(OMEGA_SEAT[0]))
    expect(omega.object.userData.cockpit).toBe(true)
    // The wheel turns with the driver's hands.
    for (let i = 0; i < 90; i++) omega.update(1, 0, 1 / 60)
    expect(omega.driver.pose.wheel).toBeLessThan(-0.8)
    omega.dispose()
  })

  it('frees every geometry and material', () => {
    const omega = new OmegaBody({ is6x6: true })
    let geometries = 0, materials = 0
    const seenG = new Set<T.BufferGeometry>(), seenM = new Set<T.Material>()
    for (const mesh of meshes(omega.object)) {
      if (!seenG.has(mesh.geometry)) { seenG.add(mesh.geometry); mesh.geometry.addEventListener('dispose', () => geometries++) }
      const m = mesh.material as T.Material
      if (!seenM.has(m)) { seenM.add(m); m.addEventListener('dispose', () => materials++) }
    }
    const parent = new T.Group(); parent.add(omega.object)
    const freed = omega.dispose()
    expect(geometries).toBe(seenG.size); expect(materials).toBe(seenM.size)
    expect(freed).toEqual({ geometries: seenG.size, materials: seenM.size })
    expect(omega.object.parent).toBeNull()
  })
})

describe('the sky roof', () => {
  const opening: RoofOpening = { centre: [0, 1, 0], halfWidth: 0.9, halfLength: 1, stow: [0, 0, 2] }

  it('is four separate panels, each in its own quarter of the opening when closed', () => {
    const omega = new OmegaBody()
    expect(omega.roof.panels).toHaveLength(4)
    expect(omega.roof.panels.map(p => p.userData.panel)).toEqual([...ROOF_PANELS])
    expect(new Set(omega.roof.panels).size).toBe(4)
    const boxes = omega.roof.panels.map(p => box(p))
    for (const [i, b] of boxes.entries()) {
      expect(omega.roof.panels[i].visible).toBe(true)
      // Left panels on the left, front panels at the front.
      expect(Math.sign(b.getCenter(new T.Vector3()).x)).toBe(i % 2 === 0 ? -1 : 1)
      for (const [j, other] of boxes.entries()) if (j !== i) expect(b.intersectsBox(other), `${ROOF_PANELS[i]} and ${ROOF_PANELS[j]}`).toBe(false)
    }
    expect(boxes[0].getCenter(new T.Vector3()).z).toBeLessThan(boxes[2].getCenter(new T.Vector3()).z)
    // Closed, they are the top of the car.
    expect(Math.max(...boxes.map(b => b.max.y))).toBeCloseTo(box(omega.object).max.y, 1)
    omega.dispose()
  })

  it('opens: every panel leaves, one after another, and none is left over the cabin', () => {
    const omega = new OmegaBody()
    const closed = omega.roof.panels.map(p => p.position.clone())
    omega.setRoofOpen(0.3)
    // Part way, the first has moved further than the last, and all are still there.
    const moved = omega.roof.panels.map((p, i) => p.position.distanceTo(closed[i]))
    expect(moved[0]).toBeGreaterThan(moved[3]); expect(moved[0]).toBeGreaterThan(0.05)
    for (const p of omega.roof.panels) expect(p.visible).toBe(true)
    omega.setRoofOpen(1)
    expect(omega.roof.open).toBe(1)
    for (const p of omega.roof.panels) expect(p.visible).toBe(false)
    // The driver is open to the sky: nothing of the roof is drawn over the head.
    omega.setRoofOpen(0)
    for (const [i, p] of omega.roof.panels.entries()) { expect(p.visible).toBe(true); expect(p.position.distanceTo(closed[i])).toBeLessThan(1e-9) }
    omega.dispose()
  })

  it('moves each panel smoothly, with no jump, and is bounded for any input', () => {
    for (let index = 0; index < 4; index++) {
      let last = roofPanelPose(index, 0, opening, { x: 0, y: 0, z: 0, tilt: 0, roll: 0, shown: 1 })
      expect([last.x, last.y, last.z, last.tilt, last.roll]).toEqual([0, 0, 0, 0, 0])
      for (let t = 0.005; t <= 1; t += 0.005) {
        const now = roofPanelPose(index, t, opening, { x: 0, y: 0, z: 0, tilt: 0, roll: 0, shown: 1 })
        expect(Math.hypot(now.x - last.x, now.y - last.y, now.z - last.z), `panel ${index} at ${t.toFixed(3)}`).toBeLessThan(0.05)
        for (const v of Object.values(now)) expect(Number.isFinite(v)).toBe(true)
        last = { ...now }
      }
      expect(roofPanelPose(index, 1, opening).shown).toBe(0)
    }
    for (const bad of [Number.NaN, -4, 9, Infinity]) expect(Number.isFinite(roofPanelPose(1, bad, opening).y)).toBe(true)
    expect(roofPanelPose(2, Number.NaN, opening).shown).toBe(1)
  })

  it('shows every panel for a warm-up, whatever the roof is set to, and puts it back', () => {
    const omega = new OmegaBody()
    omega.setRoofOpen(1)
    omega.driver.object.visible = false
    const restore = omega.exposeAllForWarm()
    for (const p of omega.roof.panels) expect(p.visible).toBe(true)
    expect(omega.driver.object.visible).toBe(true)
    // Everything the craft will draw close up is on screen for the warm-up. Not the distant
    // builds: they show only in plain paint, which every vehicle's plain set builds, and drawn in
    // the close paint they built a shader nothing ever draws.
    const distant = omega.object.children.filter(o => /-lod[12]$/.test(o.name))
    expect(distant.length).toBe(2)
    let hidden = 0
    omega.object.traverse(o => { if (!o.visible && !distant.includes(o as never)) hidden++ })
    expect(hidden).toBe(0)
    for (const build of distant) expect(build.visible).toBe(false)
    restore()
    for (const p of omega.roof.panels) expect(p.visible).toBe(false)
    expect(omega.roof.open).toBe(1); expect(omega.driver.object.visible).toBe(false)
    omega.dispose()
  })

  it('sets receiveShadow on opaque lit craftKit batches and leaves unlit/transparent roles unshadowed (#151)', () => {
    const batch = new Batch()
    const parent = new T.Group()
    const paint = craftMaterial('paint', 0x336699)
    const trim = craftMaterial('trim', 0x222222)
    const lamp = craftMaterial('lamp', 0xffffff, { glow: 0xffffff })
    const glow = craftMaterial('glow', 0x00ffff, { glow: 0x00ffff })
    const canopy = craftMaterial('canopy', 0x88ccff, { opacity: 0.4 })
    const glass = craftMaterial('glass', 0x99bbdd)
    const transPaint = craftMaterial('paint', 0x336699, { opacity: 0.5 })
    for (const m of [paint, trim, lamp, glow, canopy, glass, transPaint]) batch.box(m, [1, 1, 1], [0, 0, 0])
    const built = batch.build(parent, 'test')
    const byMat = new Map(built.map(m => [m.material, m]))
    expect(byMat.get(paint)!.receiveShadow).toBe(true)
    expect(byMat.get(trim)!.receiveShadow).toBe(true)
    expect(byMat.get(lamp)!.receiveShadow).toBe(true)
    expect(byMat.get(glow)!.receiveShadow).toBe(false)
    expect(byMat.get(canopy)!.receiveShadow).toBe(false)
    expect(byMat.get(glass)!.receiveShadow).toBe(false)
    expect(byMat.get(transPaint)!.receiveShadow).toBe(false)
    for (const m of built) { m.geometry.dispose(); (m.material as T.Material).dispose() }
  })
})
