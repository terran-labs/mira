/**
 * Headlight beams under water (#732) and the cone colour applied once (#728).
 *
 * The owner, 15 December 2026, at Cinematic 25 m down at night: "Why are there no visible beams
 * for this hovercraft underwater?" At Cinematic and Ultra the beam cones were hidden whenever the
 * froxel fog volume was on, and the volume never takes a lamp under water (#508), so no vehicle
 * threw a beam under water there. Bugs these catch:
 *  - with the froxel volume on, a submerged lamp's cone hidden or dark, for any vehicle with cones;
 *  - a submerged lamp's beam missing by day (lamps light under water at any hour);
 *  - a dry lamp drawn twice, by its cone and by the volume;
 *  - the cone colour applied twice again: three multiplies a material's colour by the mesh's
 *    instanceColor on its own, so the cones must not have one and must read their own attribute.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { hasCone, headlightCones } from '../../src/vehicles/effects/cones'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { qualityLevel } from '../../src/core/quality'
import { params } from '../../shared/params'
import { setFroxelVolumeEnabled } from '../../src/fx/post/froxelLamps'
// For the fades at the end of this file (#954). Everything above them sets the handover length to 0: no fade.
import { froxelLampDryShare } from '../../src/vehicles/effects/cones'
import { setFroxelBeamShare } from '../../src/fx/post/froxelLamps'
import { postCloudHandover, postFroxelBeamKeep } from '../../src/fx/post/params'

const restore: (() => void)[] = []
afterEach(() => { while (restore.length) restore.pop()!() })

/** The volume draws the whole of a dry beam or none of it, as at a handover length of 0. */
const withoutFade = () => beforeEach(() => {
  const prev = postCloudHandover.value
  restore.push(() => { postCloudHandover.value = prev })
  postCloudHandover.value = 0
})

/** Every vehicle kind that throws beams, from the registry: never a list of names here. */
const CONE_KINDS = VEHICLE_KINDS.map(v => v.kind).filter(k => hasCone(k) && k in LAMP_POSES) as (keyof typeof LAMP_POSES)[]

/** One vehicle's lamps `lampHeight` above (negative: below) a sea at 0 over a bed 30 m down. */
function rig(kind: keyof typeof LAMP_POSES, lampHeight: number, opts: { froxel: boolean; night: number }) {
  const prev = { lights: headlightsEnabled.value, cones: headlightCones.value, quality: qualityLevel.value }
  restore.push(() => {
    headlightsEnabled.value = prev.lights
    params.set(headlightCones.def.id, prev.cones)
    qualityLevel.value = prev.quality
    setFroxelVolumeEnabled(false)
  })
  headlightsEnabled.value = false
  params.set(headlightCones.def.id, 1)
  qualityLevel.value = 4
  setFroxelVolumeEnabled(opts.froxel)
  const systems: System[] = []
  const camera = new T.PerspectiveCamera()
  camera.position.set(-9, lampHeight + 1, 0)
  camera.updateMatrixWorld(true)
  const scene = new T.Scene()
  scene.userData.headlightLevel = opts.night
  const game = {
    scene, camera, frames: 1, renderer: { toneMappingExposure: 1 },
    add(s: System) { systems.push(s); return s },
    remove(s: System) { systems.splice(systems.indexOf(s), 1); s.dispose?.() },
  } as unknown as Game
  const terrain = {
    size: 400, renderCellSize: 4,
    heightAt: () => -30, liquidHeightAt: () => 0, liquidLevelAt: () => 0, liquidKindAt: () => 'water',
    normalAt: (_x: number, _z: number, out: T.Vector3) => out.set(0, 1, 0),
  } as unknown as Terrain
  const pose = LAMP_POSES[kind]
  const object = new T.Group()
  object.position.set(0, lampHeight - pose.y, 0)
  object.updateMatrixWorld(true)
  scene.add(object)
  const vehicle = {
    kind, object,
    body: { translation: () => ({ x: 0, y: object.position.y, z: 0 }), linvel: () => ({ x: 0, y: 0, z: 0 }) },
    prevPos: new T.Vector3(), currPos: new T.Vector3(),
    input: { x: 0, y: 0, z: 0, brakes: false, special: false },
    colors: { accent: '#40c0ff' }, wheelsGrounded: 4, wingsOpen: false, landedThisStep: false, landingImpact: 0, zorbed: false,
  } as unknown as Vehicle
  const detach = attachVehicleEffects(game, terrain, vehicle, { local: true })
  restore.push(detach)
  const world = systems[0] as unknown as { update(dt: number): void }
  world.update(1)
  const near = scene.getObjectByName('headlight-cones') as T.InstancedMesh
  const far = scene.getObjectByName('headlight-cones-beyond-water') as T.InstancedMesh
  // Write the batch as the renderer would just before drawing it.
  near.onBeforeRender?.(undefined as never, scene, camera, undefined as never, near.material as never, undefined as never)
  const colour = near.geometry.getAttribute('coneColour') as T.InstancedBufferAttribute
  const light = (i: number) => colour.getX(i) + colour.getY(i) + colour.getZ(i)
  return { near, far, light }
}

describe('headlight beams under water (#732)', () => {
  withoutFade()

  it.each(CONE_KINDS)('%s: a lamp 25 m down at night throws its beam with the froxel volume on', (kind) => {
    const r = rig(kind, -25, { froxel: true, night: 1 })
    expect(r.near.visible).toBe(true)
    expect(r.light(0)).toBeGreaterThan(0)
  })

  it.each(CONE_KINDS)('%s: a lamp 25 m down by day throws its beam too', (kind) => {
    const r = rig(kind, -25, { froxel: true, night: 0 })
    expect(r.near.visible).toBe(true)
    expect(r.light(0)).toBeGreaterThan(0)
  })

  it.each(CONE_KINDS)('%s: a lamp 25 m down throws its beam with the froxel volume off', (kind) => {
    const r = rig(kind, -25, { froxel: false, night: 1 })
    expect(r.near.visible).toBe(true)
    expect(r.light(0)).toBeGreaterThan(0)
  })

  it('leaves a dry lamp to the froxel volume: no cone drawn for it while the volume is on', () => {
    const r = rig('buggy', 2, { froxel: true, night: 1 })
    expect(r.near.visible).toBe(false)
  })
})

describe('headlight cone colour applied once (#728)', () => {
  withoutFade()

  it('gives the cone meshes no instanceColor, so three never multiplies it in a second time', () => {
    const r = rig('buggy', -5, { froxel: false, night: 1 })
    expect(r.near.instanceColor).toBeNull()
    expect(r.far.instanceColor).toBeNull()
    // The far half draws the same instances: it shares the geometry, and so the colour.
    expect(r.far.geometry).toBe(r.near.geometry)
    expect(r.near.geometry.getAttribute('coneColour')).toBeTruthy()
  })
})

describe('headlight beams while the mist volume fades, with a handover length set (#954)', () => {
  /**
   * The rig above with a fade under way: the volume has `share` of each dry beam at the update and `drawn` at the
   * draw. PostChain sets a frame's share between the two, so the batch is written again after it, for a second
   * camera in the same place (one camera's batch is written once a frame).
   */
  function fading(kind: keyof typeof LAMP_POSES, lampHeight: number, opts: { froxel: boolean; night?: number; share?: number; drawn?: number }) {
    const prev = { handover: postCloudHandover.value, keep: postFroxelBeamKeep.value }
    restore.push(() => {
      postCloudHandover.value = prev.handover
      postFroxelBeamKeep.value = prev.keep
      setFroxelBeamShare(1)
    })
    postCloudHandover.value = postCloudHandover.def.default
    // No cone kept beside the volume (#860), so what these count is the hand over alone.
    postFroxelBeamKeep.value = 0
    setFroxelBeamShare(opts.share ?? 1)
    const r = rig(kind, lampHeight, { froxel: opts.froxel, night: opts.night ?? 1 })
    setFroxelBeamShare(opts.drawn ?? opts.share ?? 1)
    const camera = new T.PerspectiveCamera()
    camera.position.set(-9, lampHeight + 1, 0)
    camera.updateMatrixWorld(true)
    r.near.onBeforeRender?.(undefined as never, undefined as never, camera, undefined as never, r.near.material as never, undefined as never)
    return r
  }

  it.each(CONE_KINDS)('%s: a lamp 25 m down keeps its whole beam, by night and by day, whatever the volume shows', (kind) => {
    for (const night of [1, 0]) {
      const whole = fading(kind, -25, { froxel: false, night }).light(0)
      expect(whole).toBeGreaterThan(0)
      for (const share of [1, 0.3]) {
        const r = fading(kind, -25, { froxel: true, night, share })
        expect(r.near.visible).toBe(true)
        expect(r.light(0)).toBeCloseTo(whole, 5)
      }
    }
  })

  it('leaves a dry lamp to the volume while the volume has the whole beam', () => {
    expect(fading('buggy', 2, { froxel: true }).near.visible).toBe(false)
  })

  it('gives a dry lamp\'s cone what a fading volume does not draw, so the beam never goes dark or doubles', () => {
    const whole = fading('buggy', 2, { froxel: false }).light(0)
    expect(whole).toBeGreaterThan(0)
    for (const share of [0, 0.3, 0.8]) {
      const r = fading('buggy', 2, { froxel: true, share })
      expect(r.near.visible).toBe(true)
      expect(r.light(0) + whole * share).toBeCloseTo(whole, 5)
    }
  })

  it('splits a beam by the share of the frame being drawn, not the one before', () => {
    // A slow frame can move the share by half in one step: a cone still on the old one leaves a dim or a double beam.
    const whole = fading('buggy', 2, { froxel: false }).light(0)
    for (const [share, drawn] of [[0.9, 0.2], [0.2, 0.9]]) {
      expect(fading('buggy', 2, { froxel: true, share, drawn }).light(0)).toBeCloseTo(whole * (1 - drawn), 5)
    }
  })

  it('takes only the dry part of a lamp just under the surface from its cone as the volume fades', () => {
    const at = (share?: number) => fading('buggy', -0.1, { froxel: share !== undefined, share }).light(0)
    const whole = at(), dry = 1 - at(1) / whole
    expect(dry).toBeCloseTo(froxelLampDryShare(0.1), 5)
    expect(dry).toBeGreaterThan(0)
    expect(dry).toBeLessThan(1)
    expect(at(0.3)).toBeCloseTo(whole * (1 - dry * 0.3), 5)
  })
})
