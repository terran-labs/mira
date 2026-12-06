import * as T from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET, MK2_EYE } from '../../src/vehicles/jetgen/shipped'
import { bays, fitOptics, type Scheme } from '../../src/dev/vehicleLab/headlights/optics'
import { beamsFrom } from '../../src/dev/vehicleLab/headlights/illumination'
import { selectionFromSearch, selectionToSearch } from '../../src/dev/vehicleLab/tree'

// Depth through the unmodified airframe at a front-view coordinate. Bin its triangles
// in screen space so every optical vertex can be checked without a full mesh raycast.
function stockDepth(meshes: T.Mesh[], vertical = false) {
  const bins = new Map<string, T.Triangle[]>()
  const cell = (n: number) => Math.floor(n * 12)
  for (const mesh of meshes) {
    const g = mesh.geometry,
      pos = g.getAttribute('position')
    const vertex = (i: number) => {
      const p = new T.Vector3().fromBufferAttribute(pos, g.index?.getX(i) ?? i)
      return vertical ? new T.Vector3(p.x, p.z, p.y) : p
    }
    for (let i = 0; i < (g.index?.count ?? pos.count); i += 3) {
      const face = new T.Triangle(vertex(i), vertex(i + 1), vertex(i + 2))
      const box = new T.Box3().setFromPoints([face.a, face.b, face.c]).expandByScalar(0.00001)
      for (let x = cell(box.min.x); x <= cell(box.max.x); x++)
        for (let y = cell(box.min.y); y <= cell(box.max.y); y++) {
          const key = x + ',' + y
          if (!bins.has(key)) bins.set(key, [])
          bins.get(key)!.push(face)
        }
    }
  }
  return (x: number, y: number) => {
    let near = Infinity,
      far = -Infinity
    for (const { a, b, c } of bins.get(cell(x) + ',' + cell(y)) ?? []) {
      const bx = b.x - a.x,
        by = b.y - a.y,
        cx = c.x - a.x,
        cy = c.y - a.y
      const area = bx * cy - by * cx
      if (Math.abs(area) < 1e-13) continue
      const u = ((x - a.x) * cy - (y - a.y) * cx) / area,
        v = (bx * (y - a.y) - by * (x - a.x)) / area
      if (u < -0.00002 || v < -0.00002 || u + v > 1.00002) continue
      const z = a.z + u * (b.z - a.z) + v * (c.z - a.z)
      near = Math.min(near, z)
      far = Math.max(far, z)
    }
    return [near, far]
  }
}

describe('Hexring headlight studies', () => {
  it('reopens the selected optics through standalone and embedded showroom queries', () => {
    for (const scheme of [...Object.keys(bays), 'stock']) {
      const selection = { vehicle: 'jet-headlights', design: scheme }
      for (const query of ['?section=vehicles', '?']) {
        expect(selectionFromSearch(query + '&vehicle=jet-headlights&scheme=' + scheme)).toMatchObject(selection)
        expect(new URLSearchParams(selectionToSearch(selection, query)).get('scheme')).toBe(scheme)
      }
    }
  })
  for (const scheme of Object.keys(bays) as Exclude<Scheme, 'stock'>[]) {
    it(scheme + ' opens the skin, retains its profile and leaves the view from the seat clear', () => {
      const jet = new NextJet(SHIPPED_JET)
      const original = jet.object.children
        .filter((o): o is T.Mesh => o instanceof T.Mesh && ['jet-paint', 'jet-dark', 'jet-panel'].includes(o.name))
        .map((o) => new T.Mesh(o.geometry.clone(), new T.MeshBasicMaterial({ side: T.DoubleSide })))
      const depth = stockDepth(original)
      // The open nozzles do not give every front-view ray a rear intersection.
      // Bound the interior with a vertical cross-section of the stock airframe.
      const height = stockDepth(
        jet.object.children.filter((o): o is T.Mesh => o instanceof T.Mesh),
        true,
      )
      const optics = fitOptics(jet.object, scheme),
        ray = new T.Raycaster()
      const opened = jet.object.children.filter(
        (o): o is T.Mesh => o instanceof T.Mesh && ['jet-paint', 'jet-dark', 'jet-panel'].includes(o.name),
      )
      const emission = beamsFrom(optics.origins, scheme === 'dual-slit')
      const lights = emission.object.children.filter((o): o is T.SpotLight => o instanceof T.SpotLight)
      const volumes = emission.object.children.filter((o): o is T.Mesh => o instanceof T.Mesh)
      expect(lights.length).toBe(optics.origins.length)
      for (const [i, light] of lights.entries()) {
        const aim = light.target.position.clone().sub(light.position).normalize()
        expect(aim.toArray().every(Number.isFinite)).toBe(true)
        expect(aim.z).toBeLessThan(0)
        expect(light.position.distanceTo(optics.origins[i])).toBeCloseTo(0)
        expect(new T.Vector3(0, 1, 0).applyQuaternion(volumes[i].quaternion).dot(aim)).toBeCloseTo(1)
      }
      emission.dispose()
      for (const p of optics.origins) {
        expect(p.toArray().every(Number.isFinite)).toBe(true)
        ray.set(new T.Vector3(p.x, p.y, -8), new T.Vector3(0, 0, 1))
        expect(ray.intersectObjects(original, false)[0].point.z).toBeCloseTo(p.z, 4)
        expect(ray.intersectObjects(opened, false)[0]?.point.z ?? Infinity).toBeGreaterThan(p.z + 0.035)
      }
      for (const mesh of optics.hardware.children as T.Mesh[]) {
        const pos = mesh.geometry.getAttribute('position')
        let outside = 0,
          tallest = -Infinity
        for (let i = 0; i < pos.count; i++) {
          const y = pos.getY(i),
            z = pos.getZ(i)
          const x = pos.getX(i)
          const [front] = depth(x, y)
          outside = Math.max(outside, front - z)
          // At a silhouette edge the vertical ray can be tangent. A point measured
          // directly on the original front surface already has a known location.
          if (Math.abs(z - front) > 0.0001) {
            const [bottom, top] = height(x, z)
            outside = Math.max(outside, bottom - y, y - top)
          }
          tallest = Math.max(tallest, y)
        }
        // Missing stock coverage, a NaN and a vertex outside the hull all fail here.
        expect(outside, mesh.name).toBeLessThan(0.0001)
        expect(tallest).toBeLessThan(MK2_EYE[1])
      }
      for (const pitch of [-0.08, 0, 0.2])
        for (const yaw of [-0.6, 0, 0.6]) {
          ray.set(new T.Vector3(...MK2_EYE), new T.Vector3(yaw, pitch, -1).normalize())
          expect(ray.intersectObject(optics.hardware, true)).toHaveLength(0)
        }
      optics.dispose()
      jet.dispose()
      for (const m of original) {
        m.geometry.dispose()
        m.material.dispose()
      }
    })
  }
})
