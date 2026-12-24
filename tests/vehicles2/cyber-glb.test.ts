/** Cyber configuration geometry, showroom materials, moving gear and shared resource ownership. */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { cyberBuildFor, CYBER_WHEELS, LEVIATHAN_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { loadTrackPod } from '../../src/vehicles/trackPod'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'

function countTriangles(root: THREE.Object3D): number {
  let n = 0
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    const g = o.geometry
    n += (g.index ? g.index.count : g.attributes.position.count) / 3
  })
  return Math.round(n)
}

const KNOWN_MATS = new Set([
  'CyberSteel', 'CyberGlass', 'CyberCladding', 'CyberLiner', 'CyberTonneau',
  'CyberAlloy', 'CyberRotor', 'CyberTyre', 'CyberTrack',
  'CyberHeadLamp', 'CyberTailLamp', 'CyberAmberLamp', 'CyberAccent', 'CyberInterior',
  'CyberSeat', 'CyberDriverSeat', 'CyberScreen', 'CyberInteriorLight',
])

/**
 * The z range of every vertex drawn with `material` under `root`, after mounting. Static parts
 * are merged into one mesh whose per-vertex `surfaceId` names the source material, so read
 * those as well as meshes that still carry the material directly.
 */
function mountedZRange(root: THREE.Object3D, material: THREE.Material): { min: number; max: number } {
  root.updateMatrixWorld(true)
  let min = Infinity, max = -Infinity
  const v = new THREE.Vector3()
  root.traverse(o => {
    if (!(o instanceof THREE.Mesh) || Array.isArray(o.material)) return
    const pos = o.geometry.attributes.position
    const surfaces = mergedSurfaces.get(o.material)
    const sid = o.geometry.attributes.surfaceId
    const wanted = surfaces ? surfaces.indexOf(material as THREE.MeshStandardMaterial) : o.material === material ? -2 : -1
    if (wanted === -1) return
    for (let i = 0; i < pos.count; i++) {
      if (wanted >= 0 && Math.round(sid.getX(i)) !== wanted) continue
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld)
      min = Math.min(min, v.z); max = Math.max(max, v.z)
    }
  })
  return { min, max }
}

describe('Cyber procedural base and configuration meshes', () => {
  it.each([CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.leviathan])(
    'keeps another truck drawn and independently painted after a configuration %i truck leaves', async cfg => {
      const six = cfg === CYBER_CONFIG.leviathan
      const spawn = async () => {
        const [base, delta, wheels] = await loadCyberShape(cfg)
        const skin = new CyberSkin(six ? LEVIATHAN_WHEELS : CYBER_WHEELS, six ? LEVIATHAN_SHAPE : CYBER_SHAPE, cfg)
        skin.attachGlbAssets(base, wheels!, delta)
        return skin
      }
      const [first, second] = await Promise.all([spawn(), spawn()])
      const body = (skin: CyberSkin) => skin.object.getObjectByName('cyber-lod0')!
        .getObjectByName('Merged static surfaces') as THREE.Mesh
      const spin = (skin: CyberSkin) => skin.object.getObjectByName('cyber-wheel-spin')!.children[0] as THREE.Mesh
      const shared = [body(first).geometry, spin(first).geometry]
      expect(body(second).geometry).toBe(shared[0])
      expect(spin(second).geometry).toBe(shared[1])
      expect(body(second).material).not.toBe(body(first).material)
      expect(spin(second).parent).not.toBe(spin(first).parent)
      let releases = 0
      const countRelease = () => { releases++ }
      for (const geometry of shared) geometry.addEventListener('dispose', countRelease)
      first.dispose()
      expect(releases).toBe(0)
      second.dispose()
      expect(releases).toBe(2)
      for (const geometry of shared) geometry.removeEventListener('dispose', countRelease)
    },
  )

  it.each([
    ['Standard', CYBER_CONFIG.standard, CYBER_WHEELS, CYBER_SHAPE, 35000],
    ['Behemoth', CYBER_CONFIG.knobby, CYBER_WHEELS, CYBER_SHAPE, 35000],
    ['Tracks', CYBER_CONFIG.tracks, CYBER_WHEELS, CYBER_SHAPE, 35000],
    ['Leviathan 6x6', CYBER_CONFIG.leviathan, LEVIATHAN_WHEELS, LEVIATHAN_SHAPE, 40000],
  ])('mounts the generated %s with Mira orientation, procedural showroom PBR, dark automotive glass, and LOD budgets', async (_label, cfg, layout, shape, maxLod0Tris) => {
    const [[base, delta, wheelSource], pod] = await Promise.all([
      loadCyberShape(cfg),
      cfg === CYBER_CONFIG.tracks ? loadTrackPod() : null,
    ])
    const body = delta ?? base
    const wheels = pod ?? wheelSource!
    base.updateMatrixWorld(true)
    body.updateMatrixWorld(true)

    // Verify canonical modular nodes and discrete LOD1/LOD2 budgets.
    expect(body.getObjectByName('LOD0_Steel')).toBeDefined()
    expect(body.getObjectByName('LOD0_Cladding')).toBeDefined()
    const lod1 = body.getObjectByName('LOD1')
    const lod2 = body.getObjectByName('LOD2')
    expect(lod1).toBeDefined()
    expect(lod2).toBeDefined()
    expect(countTriangles(lod1!)).toBeLessThanOrEqual(3000)
    expect(countTriangles(lod2!)).toBeLessThanOrEqual(750)

    const frontLight = base.getObjectByName('Shared_FrontLight')
    const rearLight = base.getObjectByName('Shared_RearLight')
    expect(frontLight).toBeDefined()
    expect(rearLight).toBeDefined()
    const frontCenter = new THREE.Box3().setFromObject(frontLight!).getCenter(new THREE.Vector3())
    const rearCenter = new THREE.Box3().setFromObject(rearLight!).getCenter(new THREE.Vector3())
    expect(frontCenter.z).toBeLessThan(-2)
    expect(rearCenter.z).toBeGreaterThan(2)

    // Every source material name must be mapped explicitly.
    for (const root of [base, body, wheels]) {
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        const pos = o.geometry.attributes.position.array
        for (let i = 0; i < pos.length; i++) expect(Number.isFinite(pos[i])).toBe(true)
        const m = Array.isArray(o.material) ? o.material[0] : o.material
        expect(KNOWN_MATS.has(m?.name ?? ''), `unmapped material ${m?.name}`).toBe(true)
      })
    }

    // Mount into CyberSkin and verify procedural PBR, dark automotive glass (no force-field hex), and animations.
    const skin = new CyberSkin(layout, shape, cfg)
    skin.attachGlbAssets(base, wheels, delta)

    const glassMat = skin.mapGlbMaterial('CyberGlass')
    expect(glassMat).toBeInstanceOf(THREE.MeshPhysicalMaterial)
    expect(roleOf(glassMat)).toBe('trim')
    expect(glassMat.userData.glass).toBe(true)
    expect(glassMat.roughness).toBeLessThanOrEqual(0.1)

    // Verify ride-view exclusions: both CyberGlass and CyberDriverSeat are marked hideInRide.
    let hiddenGlass = 0, hiddenDriverSeat = 0
    skin.object.getObjectByName('cyber-lod0')!.traverse(o => {
      if (!(o instanceof THREE.Mesh) || o.userData.hideInRide !== true) return
      if (o.material === glassMat) hiddenGlass++
      if (o.material === skin.mapGlbMaterial('CyberDriverSeat')) hiddenDriverSeat++
    })
    expect(hiddenGlass).toBeGreaterThan(0)
    expect(hiddenDriverSeat).toBeGreaterThan(0)

    // Facing as mounted: headlamps reach the nose at -Z, tail lamps reach the tail at +Z (Leviathan stretched past +3.5).
    for (const lodName of ['cyber-lod0', 'cyber-lod1', 'cyber-lod2']) {
      const lod = skin.object.getObjectByName(lodName)!
      if (lodName !== 'cyber-lod0') {
        // The tracks used to hover above the ground when their distant model appeared.
        const bottom = new THREE.Box3().setFromObject(lod, true).min.y
        expect(bottom, lodName + ' ground contact').toBeCloseTo(-cyberBuildFor(cfg).baseRest, 4)
      }
      const head = mountedZRange(lod, skin.mapGlbMaterial('CyberHeadLamp'))
      const tail = mountedZRange(lod, skin.mapGlbMaterial('CyberTailLamp'))
      expect(head.min, `${lodName} front lamp`).toBeLessThan(-2)
      expect(head.max, `${lodName} front lamp`).toBeLessThan(0)
      expect(tail.max, `${lodName} rear lamp`).toBeGreaterThan(cfg === CYBER_CONFIG.leviathan ? 3.5 : 2)
      expect(tail.min, `${lodName} rear lamp`).toBeGreaterThan(0)
    }

    // #529 Trim channel sets cladding color directly.
    skin.setColors(0xc8cfd6, 0x22ccff, 0x1a2b3c)
    expect(skin.mapGlbMaterial('CyberCladding').color.getHex()).toBe(0x1a2b3c)

    expect(skin.triangles()).toBeGreaterThan(6000)
    expect(skin.triangles()).toBeLessThanOrEqual(maxLod0Tris)
    expect(skin.object.getObjectByName('cyber-lod1')?.visible).toBe(false)
    expect(skin.object.getObjectByName('cyber-lod2')?.visible).toBe(false)

    // Wheels/tracks animate and warm cleanly behind cover.
    const wheelsGroup = skin.object.getObjectByName('cyber-wheels')!
    // One corner per wheel, plus the running gear (cyber-linkages) on wheeled builds.
    expect(wheelsGroup.children.filter(c => c.name.startsWith('cyber-wheel-'))).toHaveLength(layout.length)
    skin.setWheel(0, new THREE.Vector3(-1, 0, -2), 0.25, 1.4)
    expect(wheelsGroup.children[0].position.z).toBe(-2)
    expect(wheelsGroup.children[0].rotation.y).toBeCloseTo(0.25, 5)
    if (cfg === CYBER_CONFIG.tracks) {
      skin.setPodRock(0, 0.22)
      const rock = wheelsGroup.children[0].getObjectByName('cyber-track-rock')!
      expect(rock.rotation.x).toBeCloseTo(0.22, 5)
      const belt = wheelsGroup.children[0].getObjectByName('Track_Belt')!
      expect(belt.userData.trackScroll).not.toBe(0)
      // A turned truck must not apply its pose twice to the drawn belt.
      wheelsGroup.position.set(9, 2, -4)
      wheelsGroup.rotation.y = .7
      wheelsGroup.updateMatrixWorld(true)
      skin.setPodRock(0, .16)
      const tracks = wheelsGroup.getObjectByName('cyber-track-pod:Track_Belt') as THREE.InstancedMesh
      const transform = new THREE.Matrix4()
      tracks.getMatrixAt(0, transform)
      transform.premultiply(wheelsGroup.matrixWorld)
      for (let i = 0; i < 16; i++) expect(transform.elements[i]).toBeCloseTo(belt.matrixWorld.elements[i], 5)
      expect(tracks.geometry.getAttribute('trackScroll').getX(0)).not.toBe(0)
    }

    let drew = false
    skin.drawCoveredParts(() => {
      drew = true
      expect(skin.object.getObjectByName('cyber-lod1')?.visible).toBe(true)
      expect(skin.object.getObjectByName('cyber-lod2')?.visible).toBe(true)
    })
    expect(drew).toBe(true)
    expect(skin.object.getObjectByName('cyber-lod1')?.visible).toBe(false)
    expect(skin.object.getObjectByName('cyber-lod2')?.visible).toBe(false)
    skin.dispose()
  })

  it.each([
    ['Standard 4x4', CYBER_CONFIG.standard, CYBER_WHEELS, CYBER_SHAPE],
    ['Leviathan 6x6', CYBER_CONFIG.leviathan, LEVIATHAN_WHEELS, LEVIATHAN_SHAPE],
  ])('batches %s sculpted wheels into 1 tyre4 spin InstancedMesh + 1 non-shadow caliper InstancedMesh and trims SolarTonneau shadows (#445)', async (_label, cfg, layout, shape) => {
    const [base, delta, wheels] = await loadCyberShape(cfg)
    const skin = new CyberSkin(layout, shape, cfg)
    try {
      skin.attachGlbAssets(base, wheels!, delta)
      const wheelsGroup = skin.object.getObjectByName('cyber-wheels')!
      const batched = wheelsGroup.getObjectByName('cyber-batched-wheels')!
      expect(batched).toBeDefined()

      const spinMesh = batched.getObjectByName('cyber-wheel:spin') as THREE.InstancedMesh
      const calMesh = batched.getObjectByName('Wheel_Caliper') as THREE.InstancedMesh
      expect(spinMesh).toBeInstanceOf(THREE.InstancedMesh)
      expect(spinMesh.count).toBe(layout.length)
      expect(spinMesh.castShadow).toBe(true)
      expect(spinMesh.receiveShadow).toBe(true)
      const sources = mergedSurfaces.get(spinMesh.material as THREE.Material)
      expect(sources).toBeDefined()
      expect(sources!.length).toBeGreaterThanOrEqual(2)
      expect(sources!.length).toBeLessThanOrEqual(4)
      expect(roleOf(sources![0])).toBe('tyre')

      expect(calMesh).toBeInstanceOf(THREE.InstancedMesh)
      expect(calMesh.count).toBe(layout.length)
      expect(calMesh.castShadow).toBe(false)
      expect(calMesh.receiveShadow).toBe(true)

      // Zero per-corner wheel meshes remain inside cyber-wheel-0..n-1.
      for (let i = 0; i < layout.length; i++) {
        const corner = wheelsGroup.getObjectByName(`cyber-wheel-${i}`)!
        let meshes = 0
        corner.traverse(o => { if (o instanceof THREE.Mesh) meshes++ })
        expect(meshes).toBe(0)
      }

      // setWheel syncs both batched InstancedMesh instance matrices and treadReach stays finite.
      skin.setWheel(0, new THREE.Vector3(-1.1, 0.2, -2.0), 0.2, 0.7)
      const mSpin = new THREE.Matrix4(), mCal = new THREE.Matrix4()
      const pos = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3()
      spinMesh.getMatrixAt(0, mSpin); mSpin.decompose(pos, q, sc)
      expect(pos.x).toBeCloseTo(-1.1, 5)
      expect(pos.z).toBeCloseTo(-2.0, 5)
      calMesh.getMatrixAt(0, mCal); mCal.decompose(pos, q, sc)
      expect(pos.x).toBeCloseTo(-1.1, 5)
      expect(pos.z).toBeCloseTo(-2.0, 5)
      const reach = skin.treadReach(0, new THREE.Vector3(0, 1, 0))
      expect(reach).not.toBeNull()
      expect(reach!).toBeGreaterThan(shape.wheelRadius * 0.8)

      // SolarTonneau casts shadows ONLY on cyber-solar-backing.
      skin.solar.setEnabled(true)
      skin.solar.update(true, 10)
      const solarCasters: string[] = []
      skin.solar.object.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return
        expect(o.receiveShadow, o.name).toBe(true)
        if (o.castShadow) solarCasters.push(o.name)
      })
      expect(solarCasters).toEqual(['cyber-solar-frame'])
    } finally {
      skin.dispose()
    }
  })
})
