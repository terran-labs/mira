import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { omegaHybridVariant, omegaVariant } from '../../src/vehicles/omega/omegaVariant'
import { omegaVariantSpec } from '../../src/vehicles/omega/omegaVariantSpec'
import { OmegaWheels, POD_RADIUS } from '../../src/vehicles/omega/omegaWheels'
import { omegaRoadWheel } from '../../src/vehicles/omega/stockBase'
import { releaseVehicleGeometry } from '../../src/vehicles/skins/geometryLifetime'
import { setRole, wrapTrackScroll } from '../../src/vehicles/skins/showroom'
import { mountTrackPodCorner, updateTrackPodAnim } from '../../src/vehicles/trackPod'
import { stockTrackPod } from '../../src/vehicles/tracks/stockTrackPod'

// The hybrid mount transfers the shell's children. Leave the sight lines
// clear so only the generated hardware can block a ray.
const shellStub = () => new T.Group().add(new T.Object3D())

it('keeps the cached Behemoth wheel attached when assembling the hybrid variant', () => {
  const generated = omegaVariant(1)
  const generatedWheel = generated.getObjectByName('omega-wheel')!
  const hybrid = omegaHybridVariant(1, shellStub())
  const hybridWheel = hybrid.getObjectByName('omega-wheel')!

  expect(omegaVariant(1)).toBe(generated)
  expect(omegaVariant(1).getObjectByName('omega-wheel')).toBe(generatedWheel)
  expect(generatedWheel.parent).toBe(generated)
  expect(hybridWheel.parent).toBe(hybrid)
  expect(hybridWheel).not.toBe(generatedWheel)
  const isTyre = (part: T.Object3D): part is T.Mesh =>
    part instanceof T.Mesh && !Array.isArray(part.material) && part.material.name === 'tyre'
  const generatedTyre = generatedWheel.children.find(isTyre)
  const hybridTyre = hybridWheel.children.find(isTyre)
  expect(generatedTyre).toBeDefined()
  expect(hybridTyre?.geometry).toBe(generatedTyre?.geometry)
})

it('blocks the view of the road through the wheel from either side and inside the rim', () => {
  const ray = new T.Raycaster()
  for (const wheel of [omegaRoadWheel()!, omegaVariant(1).getObjectByName('omega-wheel')!]) {
    wheel.updateWorldMatrix(true, true)
    for (let i = 0; i < 24; i++) {
      const angle = (i + 0.5) * Math.PI / 12
      const radial = new T.Vector3(0, Math.cos(angle), Math.sin(angle))
      for (const side of [-1, 1]) {
        ray.set(radial.clone().multiplyScalar(0.14).setX(side), new T.Vector3(-side, 0, 0))
        expect(ray.intersectObject(wheel).length).toBeGreaterThan(0)
      }
      ray.set(new T.Vector3(), radial)
      expect(ray.intersectObject(wheel).length).toBeGreaterThan(0)
    }
  }
})

it('closes the view through Leviathan above the front tyre while leaving room to steer', () => {
  const spec = omegaVariantSpec(3)
  const body = omegaHybridVariant(3, shellStub()).getObjectByName('omega-body')!
  body.updateWorldMatrix(true, true)
  const axle = spec.axles[0]
  const y = (spec.restHub + spec.wheelRadius + spec.archHeight(axle)) / 2
  const clearance = spec.hubX - Math.hypot(spec.wheelRadius, spec.wheelHalfWidth)
  for (const side of [-1, 1]) {
    const ray = new T.Raycaster(new T.Vector3(2 * side, y, -axle), new T.Vector3(-side, 0, 0))
    const [hit] = ray.intersectObject(body)
    expect(hit).toBeDefined()
    expect(Math.abs(hit.point.x)).toBeLessThan(clearance)
  }
})

it('renders each compact Omega pod at its contact pose with independent reversing belts and sprockets', () => {
  const full = stockTrackPod()
  const compact = stockTrackPod('compact')
  const fullBelt = full.getObjectByName('Track_Belt') as T.Mesh
  const compactBelt = compact.getObjectByName('Track_Belt') as T.Mesh
  expect(compactBelt.geometry).toBe(fullBelt.geometry)
  expect(stockTrackPod()).toBe(full)

  const rubber = new T.MeshStandardMaterial()
  setRole(rubber, 'track')
  const metal = new T.MeshStandardMaterial()
  const mapMaterial = (name: string) => name === 'CyberTrack' ? rubber : metal
  const sides = [-1, 1]
  const owned: T.BufferGeometry[] = []
  const gear = new OmegaWheels('tracks', sides.length)
  const referencePods = sides.map(side => mountTrackPodCorner({
    podScene: full, side, targetRadius: POD_RADIUS, namePrefix: 'reference', mapMaterial, owned,
  }))
  try {
    gear.adoptTrackPodGlb(compact, mapMaterial, sides)
    const belt = gear.object.getObjectByName('omega-track-pod:Track_Belt') as T.InstancedMesh
    const sprocket = gear.object.getObjectByName('omega-track-pod:Track_Sprocket') as T.InstancedMesh
    expect(gear.object.children).toHaveLength(3)
    for (const mesh of gear.object.children) {
      expect(mesh).toBeInstanceOf(T.InstancedMesh)
      expect((mesh as T.InstancedMesh).count).toBe(sides.length)
      expect(Array.isArray((mesh as T.InstancedMesh).material)).toBe(false)
      expect(mesh.castShadow).toBe(true)
      expect(mesh.receiveShadow).toBe(true)
    }

    for (const run of [0.31, -0.22]) {
      sides.forEach((side, i) => {
        const pod = referencePods[i]
        const x = side * 0.97, y = -0.63 + i * 0.1, z = -1.6
        const steer = side * 0.2, rock = side * 0.12, size = 1.06, width = 0.94, travel = run * (i + 1)
        gear.set(i, x, y, z, steer, rock, size, width, travel)
        pod.root.position.set(x, y, z)
        pod.root.rotation.y = steer
        pod.scaleNode.scale.set(width, size, size)
        updateTrackPodAnim(pod, rock, travel, POD_RADIUS)
        pod.root.updateMatrixWorld(true)
        const matrix = new T.Matrix4()
        for (const [mesh, source] of [[belt, pod.belts[0]], [sprocket, pod.sprocket!]] as const) {
          mesh.getMatrixAt(i, matrix)
          expect(matrix.determinant()).toBeGreaterThan(0)
          matrix.elements.forEach((value, element) => expect(value).toBeCloseTo(source.matrixWorld.elements[element], 6))
        }
        expect(belt.geometry.getAttribute('trackScroll').getX(i)).toBeCloseTo(wrapTrackScroll(pod.belts[0].userData.trackScroll), 6)
        const up = new T.Vector3(0, 1, 0)
        const pose = new T.Matrix4().makeTranslation(-x, -y, -z).multiply(pod.belts[0].matrixWorld)
        const position = fullBelt.geometry.getAttribute('position')
        let lowest = Infinity
        const point = new T.Vector3()
        for (let v = 0; v < position.count; v++) lowest = Math.min(lowest, point.fromBufferAttribute(position, v).applyMatrix4(pose).y)
        expect(gear.treadReach(i, up, x, steer, rock, size, width, travel)).toBeCloseTo(-lowest, 6)
      })
      gear.commit()
    }
  } finally {
    gear.dispose()
    for (const geometry of owned) {
      // Each reference corner retained the shared source geometry separately.
      releaseVehicleGeometry(geometry)
    }
    rubber.dispose()
    metal.dispose()
  }
})
