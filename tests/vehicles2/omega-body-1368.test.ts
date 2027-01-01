import { Box3, Mesh, MeshBasicMaterial, Raycaster, Sphere, Triangle, Vector3, type BufferGeometry, type Object3D } from 'three/webgpu'
import { expect, it } from 'vitest'
import { omegaSuspensionLift, omegaTireScale } from '../../shared/omegaParams'
import { buildBehemothWheel } from '../../src/vehicles/omega/behemothWheel'
import { OMEGA, OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, wheelZ } from '../../src/vehicles/omega/omegaChassis'
import { omegaVariantSpec } from '../../src/vehicles/omega/omegaVariantSpec'
import { POD_RADIUS } from '../../src/vehicles/omega/omegaWheels'
import { StockParts } from '../../src/vehicles/omega/stockGeometry'
import { generatedOmegaShape } from '../../src/vehicles/omega/stockBase'
import { buildStockHardware } from '../../src/vehicles/omega/stockHardware'
import { buildOmegaWheel } from '../../src/vehicles/omega/stockMovingParts'
import { stockSpec } from '../../src/vehicles/omega/stockShell'
import { buildStockTrim, innerBody } from '../../src/vehicles/omega/stockTrim'
import { releaseVehicleGeometry } from '../../src/vehicles/skins/geometryLifetime'
import { mountTrackPodCorner, TRACK_POD_MAX_STEER_DEG } from '../../src/vehicles/trackPod'
import { stockTrackPod } from '../../src/vehicles/tracks/stockTrackPod'

const size = omegaTireScale.def.max!
const width = (1 + size) / 2
const shape = (id: number) => id === 0 ? stockSpec : omegaVariantSpec(id as 1 | 2 | 3)

function hits(group: Object3D, from: number[], direction: number[], limit: number) {
  const ray = new Raycaster(new Vector3(...from), new Vector3(...direction).normalize(), 0, limit)
  return ray.intersectObject(group, true).length > 0
}

it.each(OMEGA_BUILDS)('$name has solid wheel wells and a closed nose', ({ id }) => {
  const spec = shape(id)
  // No glass, tyre or removable roof can mask a hole in the fixed structure.
  const trim = buildStockTrim(spec, true)
  for (const s of [-1, 1]) {
    for (const axle of spec.axles) {
      for (const y of [-0.36, -0.18, 0, 0.09]) {
        for (const dz of [-0.24, 0, 0.24]) {
          expect(hits(trim, [2 * s, y, -axle + dz], [-s, 0, 0], 2)).toBe(true)
        }
      }
    }
    for (const y of [-0.39, -0.2, 0, 0.12]) {
      expect(hits(trim, [0.24 * s, y, -3], [0, 0, 1], 1)).toBe(true)
    }
  }
  expect(hits(trim, [-0.45, 1.25, 0], [0, -1, 0], 0.45)).toBe(false)
})

it.each(OMEGA_BUILDS)('$name retracts both side headers with each row, leaving the rear spine and bow', ({ id }) => {
  const body = new OmegaBody({ is6x6: id === 3 })
  try {
    body.attachGlb(...generatedOmegaShape(id))
    for (const level of [0, 1, 2] as const) {
      body.setLevel(level)
      for (const open of [0, 0.47, 1, 0]) {
        body.setRoofOpen(open)
        body.object.updateMatrixWorld(true)
        // Raycaster alone also hits invisible glass proxies and inactive detail levels.
        const visible: Mesh[] = []
        body.object.traverseVisible(o => { if (o instanceof Mesh) visible.push(o) })
        const overhead = (x: number, z: number) =>
          new Raycaster(new Vector3(x, 1.25, z), new Vector3(0, -1, 0), 0, 0.38)
            .intersectObjects(visible, false).length > 0
        for (const side of [-1, 1]) {
          for (const z of [-0.49, -0.2, 0.1, 0.37, 0.65, 0.93]) {
            expect(overhead(side * 0.75, z), `level ${level}, open ${open}, z ${z}`).toBe(z < 0.2 ? open === 0 : open !== 1)
          }
        }
        expect(overhead(0, -0.2)).toBe(open === 0)
        expect(overhead(0, 0.7)).toBe(true)
        expect(overhead(0.4, 0.267)).toBe(true)
      }
    }
  } finally { body.dispose() }
})

it('backs both sculpted lamp tops all the way around the corner to the D-post', () => {
  const [, rear] = buildStockHardware(true)
  for (const side of [-1, 1]) {
    for (const x of [0.72, 0.79, 0.86, 0.9]) {
      expect(hits(rear, [side * x, 0.495, 2.5], [0, 0, -1], 0.2)).toBe(true)
    }
    for (const z of [2.31, 2.35]) {
      expect(hits(rear, [side * 1.05, 0.495, z], [-side, 0, 0], 0.16)).toBe(true)
    }
    // The exposed corners of the sculpted quarter must sit behind the
    // post. A short cap hides the gap at the lens but leaves paint above it.
    expect(hits(rear, [side * 1, 0.527, 2.04], [-side, 0, 0], 1 - 0.908)).toBe(true)
    expect(hits(rear, [side * 1, 0.527, 2.17], [-side, 0, 0], 1 - 0.892)).toBe(true)
    expect(hits(rear, [side * 0.787, 0.53, 2.5], [0, 0, -1], 2.5 - 2.305)).toBe(true)
  }
})

// Bound all pitches of the actual belt, then turn its longest reach through
// steering lock. A box including everything below it also covers every drop.
function trackEnvelope(hubX: number, bump: number) {
  const material = new MeshBasicMaterial()
  const owned: BufferGeometry[] = []
  const pod = mountTrackPodCorner({
    podScene: stockTrackPod(), side: 1, targetRadius: POD_RADIUS, namePrefix: 'clearance',
    mapMaterial: () => material, owned,
  })
  pod.root.updateMatrixWorld(true)
  const support = (a: number, b: number, limit: number) => {
    const t = Math.min(limit, Math.atan2(Math.abs(b), a))
    return a * Math.cos(t) + Math.abs(b) * Math.sin(t)
  }
  let top = -Infinity, inward = 0
  const point = new Vector3()
  for (const belt of pod.belts) {
    const p = belt.geometry.attributes.position
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i).applyMatrix4(belt.matrixWorld)
      top = Math.max(top, support(point.y, point.z, 0.5) * size)
      const reach = support(Math.abs(point.z), point.y, 0.5) * size
      inward = Math.max(inward, support(Math.abs(point.x) * width, reach, TRACK_POD_MAX_STEER_DEG * Math.PI / 180))
    }
  }
  for (const mesh of owned) releaseVehicleGeometry(mesh)
  material.dispose()
  expect(inward).toBeGreaterThan(0)
  const edge = hubX - inward
  return [
    new Box3(new Vector3(edge, -3, -5), new Vector3(3, bump + top, 5)),
    new Box3(new Vector3(-3, -3, -5), new Vector3(-edge, bump + top, 5)),
  ]
}

it.each(OMEGA_BUILDS)('$name liners clear the wheel sweep at full compression and steering lock', build => {
  const parts = new StockParts()
  innerBody(parts, shape(build.id), true)
  const body = parts.build()
  const hub = OMEGA.track + build.outset
  const bump = stockSpec.restHub - build.lift - omegaSuspensionLift.def.min! + build.travel / 2
  const belt = build.gear === 'tracks' ? trackEnvelope(hub, bump) : null
  // A sphere about the hub covers all yaw and spin angles, including the
  // Behemoth shoulder blocks. The largest tyre at its stop encloses the
  // smaller sizes above the hub because the arch caps their top equally.
  const wheel = build.gear === 'offroad' ? buildBehemothWheel() : buildOmegaWheel()
  const tyre = wheel.getObjectByName('tyre') as Mesh
  const half = new Box3().setFromObject(tyre).getSize(new Vector3()).x * width / 2
  const radius = OMEGA.wheelRadius * build.tyre * size
  const sweep = build.wheels.map(wheel => {
    const y = Math.min(bump, build.archTop[wheel.front ? 0 : 1] - radius)
    return new Sphere(new Vector3(wheel.side * hub, y, wheelZ(wheel)), Math.hypot(radius, half))
  })
  const face = new Triangle(), nearest = new Vector3()
  let overlaps = 0
  body.traverse(o => {
    if (!(o instanceof Mesh)) return
    const { index, attributes } = o.geometry
    for (let i = 0; i < index.count; i += 3) {
      face.a.fromBufferAttribute(attributes.position, index.getX(i))
      face.b.fromBufferAttribute(attributes.position, index.getX(i + 1))
      face.c.fromBufferAttribute(attributes.position, index.getX(i + 2))
      if (belt ? belt.some(box => box.intersectsTriangle(face))
        : sweep.some(s => s.containsPoint(face.closestPointToPoint(s.center, nearest)))) overlaps++
    }
  })
  expect(overlaps).toBe(0)
})
