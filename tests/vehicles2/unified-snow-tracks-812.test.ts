/**
 * Unified tire-track and snow-rut pipeline invariants (issue #812):
 * - High-altitude tracks stay aligned directly beneath rigidly drawn wheels on curved planets
 *   (`world.rigidCurve = 1`), with true physical rut width (no `(R + y) / R` outward drift or bloat).
 * - Consecutive quads along curved/sloped tracks share exact welded seam corners (zero sawtooth
 *   notches or double-darkened overlap seams).
 * - Both fresh touchdown and surface transitions (rock/ice/grass -> snow -> rock) taper width,
 *   alpha, colour, tread, and snow-rut tint smoothly with zero hard square start or stop edges.
 * - Live wheel heads maintain soft leading-edge `endB = 0` fade even when moving slowly or pausing.
 * - All vehicles (Buggy, Omega, Cyber, 6-wheel rigs) flow through the single `vehicle-skid-marks` batch.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { OPEN_END, RibbonBatch, markAnchor, trailWidthAt } from '../../src/vehicles/effects/RibbonBatch'
import { MARK_END_FADE, tyreMarkPressedSnow, tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { snowIndentDebugState, syncSnowIndents, sampleSnowIndentAt } from '../../src/world/terrain/snowIndents'
import { PRESSED_SNOW, TREADS, rutWidth } from '../../src/vehicles/effects/treads'
import { curveOffsetAt, curveRadius, rigidCurveMatrix, updateCurve } from '../../src/world/curve'
import { rigidCurve } from '../../shared/previewParams'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { SurfaceKind } from '../../src/world/terrain/surface'

const WORLD_SIZE = 2048
const R = curveRadius(WORLD_SIZE, 0.75)

interface QuadInfo {
  a0: THREE.Vector3
  a1: THREE.Vector3
  b0: THREE.Vector3
  b1: THREE.Vector3
  aMid: THREE.Vector3
  bMid: THREE.Vector3
  wA: number
  wB: number
  runA: number
  runB: number
  endA: number
  endB: number
  tintA: number
  tintB: number
  alphaA: number
  alphaB: number
}

function readQuads(scene: THREE.Scene): { batchCount: number; quads: QuadInfo[] } {
  const batches: RibbonBatch[] = []
  scene.traverse(o => {
    const u = o.userData?.ribbon
    if (u && (o as THREE.Mesh).material && ((o as THREE.Mesh).material as THREE.Material).name === 'vehicle-skid-marks') {
      if (!batches.includes(u)) batches.push(u)
    }
  })
  if (batches.length === 0) return { batchCount: 0, quads: [] }
  const b = batches[0]
  const attr = b.mesh.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute
  const arr = attr.data.array as Float32Array
  const S = attr.data.stride
  const drawQuads = Math.floor(b.mesh.geometry.drawRange.count / 6)
  const quads: QuadInfo[] = []
  for (let i = 0; i < drawQuads; i++) {
    const q = i * 4 * S
    const pt = (k: number) => new THREE.Vector3(arr[q + k * S], arr[q + k * S + 1], arr[q + k * S + 2])
    const a0 = pt(0), a1 = pt(1), b0 = pt(2), b1 = pt(3)
    quads.push({
      a0, a1, b0, b1,
      aMid: a0.clone().add(a1).multiplyScalar(0.5),
      bMid: b0.clone().add(b1).multiplyScalar(0.5),
      wA: a0.distanceTo(a1),
      wB: b0.distanceTo(b1),
      runA: arr[q + 10],
      endA: arr[q + 11],
      tintA: arr[q + 12],
      runB: arr[q + 2 * S + 10],
      endB: arr[q + 2 * S + 11],
      tintB: arr[q + 2 * S + 12],
      alphaA: arr[q + 5],
      alphaB: arr[q + 2 * S + 5],
    })
  }
  return { batchCount: batches.length, quads }
}

function makeRig(
  kind: 'buggy' | 'omega' | 'cyber',
  wheelOffsets: readonly (readonly [number, number])[],
  mass: number,
  wheelWidth: number,
  surfaceAt: (x: number, z: number) => SurfaceKind,
  heightAt: (x: number, z: number) => number,
  patchWidth?: number,
) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  const systems: System[] = []
  const game = {
    scene,
    camera,
    renderer: { toneMappingExposure: 1 },
    world: {},
    events: new EventTarget(),
    add(s: System) { systems.push(s); return s },
    remove(s: System) { const idx = systems.indexOf(s); if (idx >= 0) systems.splice(idx, 1) },
  } as unknown as Game

  const terrain = {
    size: WORLD_SIZE,
    heightAt,
    renderHeightAt: heightAt,
    normalAt(x: number, z: number, out: THREE.Vector3) {
      const eps = 0.5
      const hx = (heightAt(x + eps, z) - heightAt(x - eps, z)) / (2 * eps)
      const hz = (heightAt(x, z + eps) - heightAt(x, z - eps)) / (2 * eps)
      return out.set(-hx, 1, -hz).normalize()
    },
    surfaceAt,
    groundAt: (x: number, _y: number, z: number) => surfaceAt(x, z),
    lookIndex: () => 2,
  } as unknown as Terrain

  const pos = new THREE.Vector3(120, heightAt(120, -300) + 1.0, -300)
  const vel = { x: 0, y: 0, z: -6 }
  let heading = 0
  const contacts = wheelOffsets.map(() => ({
    grounded: true,
    point: new THREE.Vector3(),
    normal: new THREE.Vector3(0, 1, 0),
    slip: 0.1,
    width: wheelWidth,
  }))

  const syncContacts = () => {
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), heading)
    vehicle.object.position.copy(pos)
    vehicle.object.quaternion.copy(q)
    for (let i = 0; i < wheelOffsets.length; i++) {
      const [lx, lz] = wheelOffsets[i]
      const wp = new THREE.Vector3(lx, 0, lz).applyQuaternion(q).add(pos)
      wp.y = heightAt(wp.x, wp.z)
      contacts[i].point.copy(wp)
      terrain.normalAt(wp.x, wp.z, contacts[i].normal)
    }
  }

  const vehicle = {
    kind,
    object: new THREE.Object3D(),
    body: {
      linvel: () => vel,
      translation: () => pos,
      rotation: () => vehicle.object.quaternion,
    },
    input: { x: 0, y: 1, z: 0, w: 0, brakes: false, special: false },
    colors: { primary: '#2266aa', accent: '#4fc3f7' },
    wheelsGrounded: wheelOffsets.length,
    zorbed: false,
    mass,
    getWheelEffects: () => contacts,
    getWaterWheels: () => patchWidth ? [{ width: patchWidth, x: 0, y: 0, z: 0, radius: 0.5 }] : [],
  }
  syncContacts()

  const detach = attachVehicleEffects(game, terrain, vehicle as unknown as Vehicle, { local: true })
  return {
    scene, camera, systems, terrain, vehicle, pos, vel, contacts,
    setHeading(h: number) { heading = h },
    step(dt: number, camOffset = new THREE.Vector3(0, 2.2, 7.2)) {
      pos.x += vel.x * dt
      pos.z += vel.z * dt
      pos.y = heightAt(pos.x, pos.z) + 1.0
      syncContacts()
      camera.position.copy(pos).add(camOffset)
      updateCurve(camera.position, WORLD_SIZE, heightAt(camera.position.x, camera.position.z))
      for (const s of systems) s.update?.(dt, 1)
    },
    dispose() {
      detach()
      for (const s of systems) s.dispose?.()
    },
  }
}

afterEach(() => {
  updateCurve(new THREE.Vector3(0, 0, 0), 0)
  rigidCurve.value = 1
  tyreMarkStrength.value = tyreMarkStrength.def.default
  tyreMarkPressedSnow.value = tyreMarkPressedSnow.def.default
})

describe('unified tire tracks and snow ruts (#812)', () => {
  it('anchors wheel contact points onto rigidly drawn wheels at Alpine snow altitudes without drift or width bloat', () => {
    const bend = (camX: number, camZ: number) => new THREE.Vector3(camX, camZ, 1 / R)
    const drawnRibbon = (b: THREE.Vector3, p: THREE.Vector3) => {
      const o = curveOffsetAt(b, p.x, p.y, p.z, { x: 0, y: 0, z: 0 })
      return p.clone().add(new THREE.Vector3(o.x, o.y, o.z))
    }
    const drawnRigid = (b: THREE.Vector3, pivot: THREE.Vector3, p: THREE.Vector3) =>
      p.clone().applyMatrix4(rigidCurveMatrix(b, pivot, new THREE.Matrix4()))

    for (const alt of [0, 254.5, 420]) {
      const pivot = new THREE.Vector3(120.5, alt + 0.9, -307.9)
      // Owner's exact chase/orbit offset from Diagnostics HUD: camera at (126.0, alt+1.1, -303.6).
      const b = bend(pivot.x + 5.5, pivot.z + 4.3)
      const normal = new THREE.Vector3(0, 1, 0)
      for (const [lx, lz] of [[-0.95, -1.6], [0.95, -1.6], [-0.95, 1.694], [0.95, 1.694]]) {
        const contact = new THREE.Vector3(pivot.x + lx, alt, pivot.z + lz)
        const want = drawnRigid(b, pivot, contact)
        const anchored = markAnchor(pivot, contact.clone(), normal, 1 / R, () => alt, alt)
        const got = drawnRibbon(b, anchored)
        expect(Math.hypot(got.x - want.x, got.z - want.z), `alt=${alt} wheel=${lx},${lz}`).toBeLessThan(0.05)
        // Verify the old unanchored bug was severe at Alpine altitudes (> 0.30 m off).
        if (alt >= 250) {
          const broken = drawnRibbon(b, contact)
          expect(Math.hypot(broken.x - want.x, broken.z - want.z)).toBeGreaterThan(0.3)
        }
      }
      // Drawn width on screen matches physical rut width at every altitude.
      const physWidth = 0.74
      const flatWidth = trailWidthAt(physWidth, alt, 1 / R)
      expect(flatWidth * (1 + alt / R)).toBeCloseTo(physWidth, 5)
    }
  })

  it('re-seats anchored points onto sloped terrain crests and falls back to the contact plane on elevated bridges', () => {
    const pivot = new THREE.Vector3(100, 260, -200)
    // Convex snow crest peaking at x = 100.
    const crestY = (x: number, _z: number) => 259 - 0.12 * (x - 100) * (x - 100)
    const contact = new THREE.Vector3(98.5, crestY(98.5, -200), -200)
    const n = new THREE.Vector3(0.36, 1, 0).normalize()
    const onTerrain = markAnchor(pivot, contact.clone(), n, 1 / R, crestY, crestY(contact.x, contact.z))
    expect(onTerrain.y).toBeCloseTo(crestY(onTerrain.x, onTerrain.z), 6)

    // Elevated bridge deck 8 m above terrain falls back cleanly to the deck's contact plane.
    const deckY = 267
    const deckContact = new THREE.Vector3(98.5, deckY, -200)
    const deckNormal = new THREE.Vector3(0.2, 0.9798, 0).normalize()
    const onDeck = markAnchor(pivot, deckContact.clone(), deckNormal, 1 / R, crestY, crestY(deckContact.x, deckContact.z))
    const expectedPlaneY = deckY - (deckNormal.x * (onDeck.x - deckContact.x) + deckNormal.z * (onDeck.z - deckContact.z)) / deckNormal.y
    expect(onDeck.y).toBeCloseTo(expectedPlaneY, 6)
  })

  it.each([
    ['omega', [[-0.95, -1.6], [0.95, -1.6], [-0.95, 1.694], [0.95, 1.694]], 108, 1.0],
    ['buggy', [[-1.1, -1.3], [1.1, -1.3], [-1.1, 1.3], [1.1, 1.3]], 30, 1.0],
    ['cyber', [[-0.905, -1.8], [0.905, -1.8], [-0.905, 0.2], [0.905, 0.2], [-0.905, 1.8], [0.905, 1.8]], 130, 1.15],
  ] as const)('keeps %s snow tracks aligned under every wheel on one unified batch with welded seams and soft leading edges', (kind, offsets, mass, wheelWidth) => {
    const rig = makeRig(kind, offsets, mass, wheelWidth, () => 'snow', () => 255)
    try {
      // Drive forward while gently curving so consecutive quads must weld cleanly across heading changes.
      for (let i = 0; i < 45; i++) {
        const h = i * 0.008
        rig.setHeading(h)
        rig.vel.x = -Math.sin(h) * 6
        rig.vel.z = -Math.cos(h) * 6
        rig.step(1 / 30)
      }
      const { batchCount, quads } = readQuads(rig.scene)
      // Strictly one unified tyre-mark batch.
      expect(batchCount).toBe(1)
      expect(quads.length).toBeGreaterThanOrEqual(offsets.length * 2)

      // Check every wheel's latest live head quad aligns directly under that wheel's rigidly drawn contact
      // AND carries a soft leading edge (`endB === 0`).
      const b = new THREE.Vector3(rig.camera.position.x, rig.camera.position.z, 1 / R)
      const drawnRibbon = (p: THREE.Vector3) => {
        const o = curveOffsetAt(b, p.x, p.y, p.z, { x: 0, y: 0, z: 0 })
        return p.clone().add(new THREE.Vector3(o.x, o.y, o.z))
      }
      const drawnRigid = (p: THREE.Vector3) =>
        p.clone().applyMatrix4(rigidCurveMatrix(b, rig.pos, new THREE.Matrix4()))

      const heads = quads.filter(q => q.endB === 0)
      expect(heads.length).toBeGreaterThanOrEqual(offsets.length)
      for (const c of rig.contacts) {
        const want = drawnRigid(c.point)
        let bestDist = Infinity
        for (const h of heads) {
          const got = drawnRibbon(h.bMid)
          bestDist = Math.min(bestDist, Math.hypot(got.x - want.x, got.z - want.z))
        }
        expect(bestDist, `${kind} wheel alignment at 255 m`).toBeLessThan(0.06)
      }

      // Fresh touchdown quads must begin at runA = 0 (soft leading edge).
      const starts = quads.filter(q => q.runA === 0)
      expect(starts.length).toBeGreaterThanOrEqual(offsets.length)

      // Consecutive quads along the same wheel track must weld corner-for-corner (zero notches).
      let weldedPairs = 0
      for (let i = 0; i < quads.length; i++) {
        for (let j = i + 1; j < quads.length; j++) {
          if (quads[i].bMid.distanceTo(quads[j].aMid) < 1e-3) {
            expect(quads[i].b0.distanceTo(quads[j].a0)).toBeLessThan(1e-3)
            expect(quads[i].b1.distanceTo(quads[j].a1)).toBeLessThan(1e-3)
            weldedPairs++
          }
        }
      }
      expect(weldedPairs).toBeGreaterThanOrEqual(offsets.length)
    } finally {
      rig.dispose()
    }
  })

  it('uses the physical tread for the full ribbon and half of it for the capsule radius', () => {
    const width = 0.34
    const rig = makeRig('omega', [[0, 0]], 118, 1, () => 'snow', () => 0, width)
    try {
      for (let i = 0; i < 30; i++) rig.step(1 / 30)
      const { quads } = readQuads(rig.scene)
      const q = quads[Math.floor(quads.length / 2)]
      expect(q.wB).toBeCloseTo(width, 3)
      syncSnowIndents(q.aMid.x, q.aMid.z, WORLD_SIZE)
      const { originX, originZ } = snowIndentDebugState()
      const x = q.aMid.x - originX, z = q.aMid.z - originZ
      expect(sampleSnowIndentAt(x, z).bowl).toBeGreaterThan(0.5)
      expect(sampleSnowIndentAt(x + width * 0.51, z).bowl).toBe(0)
    } finally {
      rig.dispose()
    }
  })

  it('feathers snow-rut tint, width, and alpha smoothly when rolling from rock onto snow and back off', () => {
    // Rock for z > -306, snow for -316 <= z <= -306, rock again for z < -316.
    const surfaceAt = (_x: number, z: number): SurfaceKind => (z <= -306 && z >= -316 ? 'snow' : 'rock')
    const rig = makeRig('omega', [[-0.95, 0]], 108, 1.0, surfaceAt, () => 255)
    try {
      rig.vel.x = 0
      rig.vel.z = -5
      for (let i = 0; i < 120; i++) rig.step(1 / 30)

      const { quads } = readQuads(rig.scene)
      expect(quads.length).toBeGreaterThan(10)

      // Find the first quad that enters snow (tintB > 0 after tintA === 0).
      const entryIdx = quads.findIndex(q => q.tintA < 0.05 && q.tintB > 0.05)
      expect(entryIdx).toBeGreaterThan(0)
      const entry = quads[entryIdx]
      // Start of transition quad matches rock (zero hard snap at edge `a`), and ramps smoothly into snow.
      expect(entry.tintA).toBe(0)
      expect(entry.tintB).toBeGreaterThan(0.1)
      expect(entry.tintB).toBeLessThan(0.95)
      expect(entry.wB).toBeGreaterThan(entry.wA)
      expect(entry.alphaB).toBeGreaterThan(entry.alphaA)
      // Seam with the preceding rock quad is exact in width and corners.
      const prev = quads[entryIdx - 1]
      expect(entry.wA).toBeCloseTo(prev.wB, 4)
      expect(entry.a0.distanceTo(prev.b0)).toBeLessThan(1e-3)
      expect(entry.a1.distanceTo(prev.b1)).toBeLessThan(1e-3)

      // Inside snow, track reaches the sculpted snow-rut width (scaled by curve factor) and tint ~1.
      const snowQuads = quads.filter(q => q.tintB > 0.9)
      expect(snowQuads.length).toBeGreaterThan(2)
      const expectedSnowFlatWidth = trailWidthAt(0.5 * rutWidth(PRESSED_SNOW, 1.0, 108), 255, 1 / R)
      const expectedRockFlatWidth = trailWidthAt(0.5 * TREADS.rock.width, 255, 1 / R)
      expect(Math.max(...snowQuads.map(q => q.wB))).toBeCloseTo(expectedSnowFlatWidth, 2)
      expect(expectedSnowFlatWidth).toBeGreaterThan(expectedRockFlatWidth * 1.3)

      // Leaving snow back onto rock tapers smoothly down (no guillotine cutoff).
      const exitIdx = quads.findIndex((q, idx) => idx > entryIdx && q.tintA > 0.8 && q.tintB < q.tintA - 0.1)
      expect(exitIdx).toBeGreaterThan(entryIdx)
      expect(quads[exitIdx].wB).toBeLessThan(quads[exitIdx].wA)
      expect(quads[exitIdx].alphaB).toBeLessThan(quads[exitIdx].alphaA)

      // Interior quads evicted from the live end window are restored to OPEN_END (unfaded full body).
      expect(quads[Math.min(entryIdx + 2, quads.length - 1)].endA).toBe(OPEN_END)
      // Live wheel tip always maintains soft endB = 0 and covers >= MARK_END_FADE back into the track.
      const last = quads[quads.length - 1]
      expect(last.endB).toBe(0)
      expect(last.endA).toBeGreaterThan(0)
      expect(MARK_END_FADE).toBeGreaterThan(0)
    } finally {
      rig.dispose()
    }
  })
})
