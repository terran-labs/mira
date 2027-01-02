import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wingScan } from '../../shared/previewParams'
import { CANOPY_STATIONS, CANOPY_TAIL } from '../../src/vehicles/buggygen/parts/canopy'
import { TUB } from '../../src/vehicles/buggygen/parts/interior'
import { WING_COCKPIT_CUTOUT } from '../../src/vehicles/buggygen/parts/wings'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { mergedSurfaces, type VehicleDetail } from '../../src/vehicles/skins/mergeStatic'

const CANOPY_CROWN_MAX = Math.max(...CANOPY_STATIONS.map(s => s[3])) + 0.05
const CANOPY_MIN_Z = CANOPY_STATIONS[0][0]
const CANOPY_MAX_Z = CANOPY_TAIL.reach
const CANOPY_HALF_WIDTH = Math.max(...CANOPY_STATIONS.map(s => s[1]))

/**
 * True when `(x, y, z)` enters the Buggy's visible cockpit interior volume: inside the open
 * cockpit tub plan superellipse, above the opaque tub floor/wall bowl (`interior.ts`), and
 * beneath the transparent canopy crown (`canopy.ts`).
 */
function insideVisibleCockpitInterior(x: number, y: number, z: number): boolean {
  const dz = z - TUB.y
  if (Math.abs(dz) >= TUB.halfLen || Math.abs(x) >= TUB.halfWid) return false
  const exp = 2 / TUB.square
  const u = Math.pow(
    Math.pow(Math.abs(x) / TUB.halfWid, exp) + Math.pow(Math.abs(dz) / TUB.halfLen, exp),
    1 / exp,
  )
  if (u >= 1) return false
  const innerRimTop = TUB.deck + TUB.deckRise * z + TUB.rimLift - TUB.rimRoll
  const tubSurfaceY = TUB.floor + (innerRimTop - TUB.floor) * Math.pow(u, 10.8)
  return y > tubSurfaceY - 1e-4 && y < CANOPY_CROWN_MAX
}

/** Collect visible wing triangles in skin-local coordinates across both near and distant LODs. */
function visibleWingTriangles(skin: MiraBuggySkin): [THREE.Vector3, THREE.Vector3, THREE.Vector3][] {
  skin.object.updateWorldMatrix(true, true)
  const inverse = skin.object.matrixWorld.clone().invert()
  const tris: [THREE.Vector3, THREE.Vector3, THREE.Vector3][] = []
  const seenGeoms = new Set<THREE.BufferGeometry>()
  skin.object.traverseVisible(object => {
    if (!(object instanceof THREE.Mesh)) return
    const geometry = object.geometry
    const position = geometry.getAttribute('position')
    if (!position) return
    const surfaces = mergedSurfaces.get(object.material as THREE.Material)
    const wingSurfaceId = surfaces?.findIndex(m => m.name === 'Buggy flight wing') ?? -1
    const isNearWing = geometry.hasAttribute('wingPlan')
    if (!isNearWing && wingSurfaceId < 0) return
    if (seenGeoms.has(geometry)) return
    seenGeoms.add(geometry)
    const surfaceIds = geometry.getAttribute('surfaceId')
    const toSkin = inverse.clone().multiply(object.matrixWorld)
    const index = geometry.index
    const triCount = (index ? index.count : position.count) / 3
    for (let t = 0; t < triCount; t++) {
      const ia = index ? index.getX(t * 3) : t * 3
      const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1
      const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2
      if (wingSurfaceId >= 0 && surfaceIds.getX(ia) !== wingSurfaceId) continue
      const va = new THREE.Vector3().fromBufferAttribute(position, ia).applyMatrix4(toSkin)
      const vb = new THREE.Vector3().fromBufferAttribute(position, ib).applyMatrix4(toSkin)
      const vc = new THREE.Vector3().fromBufferAttribute(position, ic).applyMatrix4(toSkin)
      tris.push([va, vb, vc])
    }
  })
  return tris
}

const BARYCENTRIC_SAMPLES: readonly [number, number, number][] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
  [0.5, 0.5, 0],
  [0.5, 0, 0.5],
  [0, 0.5, 0.5],
  [1 / 3, 1 / 3, 1 / 3],
  [0.6, 0.2, 0.2],
  [0.2, 0.6, 0.2],
  [0.2, 0.2, 0.6],
  [0.75, 0.125, 0.125],
  [0.125, 0.75, 0.125],
  [0.125, 0.125, 0.75],
]

describe('Buggy wing cockpit clearance (#2115)', () => {
  it('keeps zero wing vertices or triangle interiors inside the visible cockpit volume across openAmount x (steer, pitch) and all LODs', async () => {
    const root = new THREE.Group()
    const callbacks = new Set<VehicleDetail>()
    const setDetail: VehicleDetail = (distance, remote, level) => callbacks.forEach(fn => fn(distance, remote, level))
    root.userData.registerVehicleDetail = (fn: VehicleDetail) => {
      callbacks.add(fn)
      return () => callbacks.delete(fn)
    }

    const skin = new MiraBuggySkin()
    root.add(skin.object)
    const originalScan = wingScan.value
    const sample = new THREE.Vector3()
    const tip = new THREE.Vector3()

    try {
      await skin.ready
      const openStates = [0, 0.25, 0.5, 0.75, 1.0] as const
      const deflections = [-1, 0, 1] as const
      const lods: readonly { name: string; distance: number; remote: boolean }[] = [
        { name: 'near', distance: 0, remote: false },
        { name: 'mid', distance: 60, remote: true },
        { name: 'far', distance: 150, remote: true },
      ]

      for (const scan of [1, 0] as const) {
        params.set(wingScan.def.id, scan)
        for (const lod of lods) {
          setDetail(lod.distance, lod.remote, 2)
          for (const open of openStates) {
            for (const steer of deflections) {
              for (const pitch of deflections) {
                skin.setWings(open, steer, pitch)
                const tris = visibleWingTriangles(skin)
                if (lod.name === 'near' && open === 0) {
                  expect(tris).toHaveLength(0)
                  continue
                }
                expect(tris.length).toBeGreaterThan(0)

                for (const [va, vb, vc] of tris) {
                  for (const [wa, wb, wc] of BARYCENTRIC_SAMPLES) {
                    sample.set(
                      va.x * wa + vb.x * wb + vc.x * wc,
                      va.y * wa + vb.y * wb + vc.y * wc,
                      va.z * wa + vb.z * wb + vc.z * wc,
                    )
                    expect(
                      insideVisibleCockpitInterior(sample.x, sample.y, sample.z),
                      `wing intruded cockpit at scan=${scan} lod=${lod.name} open=${open} steer=${steer} pitch=${pitch} point=(${sample.x.toFixed(3)},${sample.y.toFixed(3)},${sample.z.toFixed(3)})`,
                    ).toBe(false)

                    // Fully deployed wings also clear the entire transparent canopy footprint in XZ
                    // so wing roots seat inside the opaque outer side-pods/hood/rear-deck.
                    if (open === 1) {
                      const inCanopyFootprint =
                        Math.abs(sample.x) < CANOPY_HALF_WIDTH - 1e-3 &&
                        sample.z > CANOPY_MIN_Z + 1e-3 &&
                        sample.z < CANOPY_MAX_Z - 1e-3
                      expect(
                        inCanopyFootprint,
                        `deployed wing intruded canopy XZ footprint at scan=${scan} lod=${lod.name} steer=${steer} pitch=${pitch} point=(${sample.x.toFixed(3)},${sample.y.toFixed(3)},${sample.z.toFixed(3)})`,
                      ).toBe(false)
                    }
                  }
                }
              }
            }
          }

          // Wingtip anchors stay intact at full wingspan on every LOD.
          skin.setWings(1, 0, 0)
          expect(skin.getWingTip(1, tip)).toBe(true)
          expect(tip.x).toBeGreaterThan(7.9)
          expect(skin.getWingTip(-1, tip)).toBe(true)
          expect(tip.x).toBeLessThan(-7.9)
        }
      }

      // Sanity check exported cutout strictly clears both the tub opening and canopy dome.
      expect(WING_COCKPIT_CUTOUT.halfWidth).toBeGreaterThan(CANOPY_HALF_WIDTH)
      expect(WING_COCKPIT_CUTOUT.frontZ).toBeLessThan(CANOPY_MIN_Z)
      expect(WING_COCKPIT_CUTOUT.backZ).toBeGreaterThan(CANOPY_MAX_Z)
    } finally {
      params.set(wingScan.def.id, originalScan)
      skin.dispose()
    }
  })
})
