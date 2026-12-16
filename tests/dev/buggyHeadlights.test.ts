import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buildSockets } from '../../src/vehicles/buggygen/parts/sockets'
import { setRole } from '../../src/vehicles/skins/showroom'
import {
  type BodySurface, HOUSINGS, NOSE_LAMP, SHACKLE_LAMP, SILVER_FLOOR, buildHousing, housingHeight, lampFrame, lampMaterials, lampTrianglesNear, stripLamps, wellShare,
} from '../../src/dev/vehicleLab/buggyLamps/study'

/**
 * The buggy headlights study (issue #407). The owner: the lamps were jet black, the body was
 * not lofted into them, and there was a second pair up by the spring shackles. These hold the
 * study's answers: the second pair is gone from its copy of the buggy, every housing leaves the
 * body with no step, and the optics return light with the lamps off.
 */
const side = (v: THREE.Vector3, s: number) => new THREE.Vector3(v.x * s, v.y, v.z)

/** A stand-in for the buggy's fittings: the game's own lamp and bezel geometry, each on a material with its role. */
function fittings() {
  const root = new THREE.Group()
  const lens = setRole(new THREE.MeshStandardMaterial(), 'lamp'), chrome = setRole(new THREE.MeshStandardMaterial(), 'chrome'), paint = setRole(new THREE.MeshStandardMaterial(), 'paint')
  for (const piece of buildSockets(0).pieces) {
    const material = /lens|lamp|head/i.test(piece.role) ? lens : /chrome/i.test(piece.role) ? chrome : paint
    const mesh = new THREE.Mesh(piece.geometry, material)
    mesh.name = piece.role
    root.add(mesh)
  }
  return root
}

describe('buggy headlights study', () => {
  it('keeps the original housings addressable alongside the faired nacelle', () => {
    expect(HOUSINGS.map(h => h.id)).toEqual(['nacelle', 'slit', 'twin', 'nacelle-2'])
    expect(new Set(HOUSINGS.map(h => JSON.stringify([h.a, h.b, h.wells]))).size).toBe(HOUSINGS.length)
    for (const h of HOUSINGS) {
      expect(h.wells.length).toBeGreaterThanOrEqual(1)
      // Every opening lies inside its sheet, and is pressed no deeper than the sheet stands.
      for (const w of h.wells) expect(((Math.abs(w.at) + w.a) / h.a) ** 2, h.id).toBeLessThan(.8)
      expect(h.depth).toBeLessThan(h.height)
    }
  })

  it('lofts every housing out of the body: no height and no slope at its edge', () => {
    for (const h of HOUSINGS) {
      for (let k = 0; k < 24; k++) {
        const a = k / 24 * Math.PI * 2, x = h.a * Math.cos(a), y = h.b * Math.sin(a)
        expect(housingHeight(h, x, y)).toBe(0)
        expect(housingHeight(h, x * 1.3, y * 1.3)).toBe(0)
        // A centimetre in from the edge it has risen by under an eighth of its crown, and half that far in by under a third of that.
        const inside = 1 - .01 / Math.hypot(x, y)
        const one = housingHeight(h, x * inside, y * inside), half = housingHeight(h, x * (1 + inside) / 2, y * (1 + inside) / 2)
        expect(one, h.id).toBeLessThan(h.height * .12)
        expect(one).toBeGreaterThan(0)
        expect(half, h.id).toBeLessThan(one * .3)
      }
      // It stands proud between the edge and the lamp, and the lamp is set down into it.
      const lip = Math.max(...Array.from({ length: 200 }, (_, i) => housingHeight(h, 0, h.b * i / 200)))
      expect(lip).toBeGreaterThan(.008)
      const w = h.wells[0]
      expect(wellShare(h, w.at, 0)).toBe(1)
      expect(housingHeight(h, w.at, 0)).toBeLessThan(lip)
    }
  })

  it('lays the sheet on the body it is given, on both sides, with nothing left hanging', () => {
    for (const s of [1, -1]) for (const h of HOUSINGS) {
      const f = lampFrame(s, h.turn)
      // A flat body square to the lamp, 2 cm behind its centre.
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(f.n, f.centre.clone().addScaledVector(f.n, -.02))
      const body: BodySurface = { cast(origin, direction) { const t = new THREE.Vector3(); return new THREE.Ray(origin, direction).intersectPlane(plane, t) ? t : null } }
      const built = buildHousing(h, s, body)
      expect(built.edgeStep).toBeLessThan(1e-9)
      const skin = built.skin.getAttribute('position'), p = new THREE.Vector3()
      let highest = -Infinity, lowest = Infinity
      for (let i = 0; i < skin.count; i++) {
        p.fromBufferAttribute(skin, i)
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
        const off = plane.distanceToPoint(p)
        highest = Math.max(highest, off); lowest = Math.min(lowest, off)
      }
      // Never under the body by more than the millimetre its edge is tucked in, never higher than its crown.
      expect(lowest).toBeGreaterThan(-.0011)
      expect(highest).toBeLessThanOrEqual(h.height + 1e-6)
      // One reflector and emitter for each projector, facing out.
      expect(built.origins.length).toBe(h.id === 'slit' ? 3 : h.wells.length)
      for (const o of built.origins) expect(plane.distanceToPoint(o)).toBeGreaterThan(0)
      expect(built.aim.dot(f.n)).toBeCloseTo(1, 6)
      for (const g of [built.reflector, built.glass, built.core]) expect(g.getAttribute('position').count).toBeGreaterThan(12)
      // A front-faced ray from the paired front camera must hit every lens seat on both sides.
      const mesh = new THREE.Mesh(built.glass, new THREE.MeshBasicMaterial())
      const facing = new THREE.Vector3()
      const normal = built.glass.getAttribute('normal')
      const lens = built.glass.getAttribute('position')
      const perWell = lens.count / h.wells.length
      for (let i = 0; i < lens.count; i += perWell) {
        const target = new THREE.Vector3().fromBufferAttribute(lens, i)
        const eye = new THREE.Vector3(0, target.y + .21, target.z - 2.45)
        const ray = new THREE.Raycaster(eye, target.clone().sub(eye).normalize())
        expect(ray.intersectObject(mesh).length, `${h.id} facing side ${s}`).toBeGreaterThan(0)
        expect(facing.fromBufferAttribute(normal, i).dot(f.n)).toBeGreaterThan(0)
      }
      mesh.material.dispose()
      for (const g of [built.skin, built.reflector, built.glass, built.core]) g.dispose()
    }
    // The left lamp is the mirror of the right.
    const right = lampFrame(1), left = lampFrame(-1)
    expect(left.centre.x).toBeCloseTo(-right.centre.x, 9)
    expect(left.n.x).toBeCloseTo(-right.n.x, 9)
  })

  it('removes the lamp pair beside the front shocks, and the old nose lamps the housings replace', () => {
    const root = fittings()
    const shackle = (r: THREE.Object3D) => [1, -1].reduce((n, s) => n + lampTrianglesNear(r, side(SHACKLE_LAMP.centre, s), SHACKLE_LAMP.reach), 0)
    const nose = (r: THREE.Object3D) => [1, -1].reduce((n, s) => n + lampTrianglesNear(r, side(NOSE_LAMP.centre, s), NOSE_LAMP.reach), 0)
    // As the game builds it there are two pairs.
    expect(shackle(root)).toBeGreaterThan(20)
    const noseBefore = nose(root)
    expect(noseBefore).toBeGreaterThan(20)
    const result = stripLamps(root)
    expect(result.removed).toBeGreaterThan(20)
    // Zero lamp faces left beside the shocks, on either side, and the old nose lamps are gone for the housings.
    expect(shackle(root)).toBe(0)
    expect(result.nose).toBe(noseBefore)
    expect(nose(root)).toBe(0)
    // The two places are far enough apart that cutting one cannot reach the other.
    expect(SHACKLE_LAMP.centre.distanceTo(NOSE_LAMP.centre)).toBeGreaterThan(SHACKLE_LAMP.reach + NOSE_LAMP.reach)
    // A second pass finds nothing more to cut.
    expect(stripLamps(root)).toEqual({ removed: 0, nose: 0 })
  })

  it('gives the optics light of their own with the lamps off: never black', () => {
    const m = lampMaterials()
    expect(SILVER_FLOOR).toBeGreaterThan(.1)
    expect(m.lit.value).toBe(0)
    // Both carry an emissive of their own, and the reflector is bright silver, not a dark metal.
    expect(m.reflector.emissiveNode).toBeTruthy()
    expect(m.glass.emissiveNode).toBeTruthy()
    expect(m.reflector.color.r + m.reflector.color.g + m.reflector.color.b).toBeGreaterThan(2.2)
    expect(m.reflector.flatShading).toBe(true)
    expect(m.glass.transparent).toBe(true)
    m.dispose()
  })
})
