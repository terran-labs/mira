/**
 * Cross-water rendering invariants for energy grapples, dry-land fallback sorting, split
 * transparent batches, and refraction gate behavior.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { WATER_RENDER_ORDER, createLeadWater, leadWaterClip } from '../../src/world/terrain/volcanics'
import { clipmapLayoutFor } from '../../src/world/water/clipmap'
import { AcrossSurface, BELOW_WATER_SHIFT, trackedAcrossWater, orderFor } from '../../src/world/water/acrossSurface'
import { attachWaterHalf, beyondSurface, hasWaterSplit, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } from '../../src/world/water/sideOfSurface'
import { grappleGroundHeight, type GrappleSurfaceTerrain } from '../../src/gear/bungee/drape'
import { TetherLook } from '../../src/gear/bungee/tether'
import { JetPlume } from '../../src/vehicles/jetgen/JetPlume'
import { MK2_FITTINGS } from '../../src/vehicles/jetgen/shipped'
import { ZorbShield, ZorbBall } from '../../src/vehicles/zorb'
import { LiftFieldLook } from '../../src/gear/yoink/field'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { PesterCloud } from '../../src/gear/pester/cloud'
import { ImpactPulses } from '../../src/gear/pulse'
import { SparkBatch } from '../../src/gear/impact/SparkBatch'
import { ScorchMarks } from '../../src/gear/impact/ScorchMarks'
import { AbyssalFauna } from '../../src/world/water/AbyssalFauna'
import { ReefDwellers } from '../../src/world/creatures/seaFauna/dwellers'
import { seaSkin } from '../../src/world/creatures/seaFauna/skin'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { WhaleSharks } from '../../src/world/water/whaleSharks/WhaleSharks'
import { emptyPlan } from '../../src/world/water/whaleSharks/plan'
import { UnderwaterBubbles } from '../../src/world/water/bubbles'
import { Motes } from '../../src/world/water/motes'
import { GroundGlow } from '../../src/gear/fireworks/GroundGlow'
import { GLARE_ORDER, HeadlampBatch } from '../../src/vehicles/effects/headlampOptics'
import { createWorld, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { crystalTranslucency } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { BenthicReef, CRYSTAL_RENDER_ORDER } from '../../src/world/terrain/BenthicReef'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from '../world/sharedTerrain'
import { ChargeField } from '../../src/gear/chargeField'
import { PlacementCache, seabedDepthNeeded, seabedDome, type BuildPiece } from '../../src/build/playerBase'
import { glassAcrossMode } from '../../src/world/architecture/SpaceBaseSystem'
import { buildGlassBuffer, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'

describe('an open lead in sea ice is a real water surface in the draw order (#892)', () => {
  // Bug caught: lead water painted on the opaque ice, so nothing under it showed and nothing
  // transparent could sort against it. The lead's water is the sea's own transparent surface, in
  // the sea's place in the draw order, masked to the leads.
  it('draws at the water render order as a transparent surface cut to the leads', () => {
    const water = createLeadWater()
    const clip = leadWaterClip(clipmapLayoutFor(0), water)
    try {
      expect(clip.renderOrder).toBe(WATER_RENDER_ORDER)
      expect(water.material.transparent).toBe(true)
      expect(water.material.maskNode).not.toBeNull()
      let meshes = 0
      clip.group.traverse(o => { if ((o as THREE.Mesh).isMesh) { meshes++; expect((o as THREE.Mesh).renderOrder).toBe(WATER_RENDER_ORDER) } })
      expect(meshes).toBeGreaterThan(0)
    } finally { clip.dispose(); water.material.dispose() }
  })
})

describe('underwater grapple drape and transparent effect water splits', () => {
  afterEach(() => {
    resetWaterSplitSurface()
  })

  it('keeps a water-contact pulse bright and clears a reused dry outline slot', () => {
    const scene = new THREE.Scene()
    const pulses = new ImpactPulses({ scene } as Game)
    const at = new THREE.Vector3()
    const up = new THREE.Vector3(0, 1, 0)
    const batch = (name: string) => scene.children.find(child =>
      (child as THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>).material?.name === name
    ) as THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>
    const light = batch('gear impact ring')
    const edge = batch('gear ring edge')
    const outline = edge.geometry.getAttribute('edgeLook')
    const dry = { radius: 2, seconds: 0.8, color: new THREE.Color(0, 1, 0) }
    const wet = { ...dry, darkEdge: false }
    const rendered = new THREE.Color()
    try {
      for (let i = 0; i < light.count; i++) pulses.emit(at, up, dry)
      pulses.update(0.1)
      expect(edge.visible).toBe(true)
      expect(outline.getX(0)).toBeGreaterThan(0)

      pulses.emit(at, up, wet)
      pulses.emit(at, up, { ...wet, color: new THREE.Color(1, 0, 0) })
      pulses.update(0)
      expect(outline.getX(0)).toBe(0)
      expect(outline.getX(1)).toBe(0)
      expect(outline.getX(2)).toBeGreaterThan(0)
      expect(light.visible).toBe(true)
      expect(light.material.blending).toBe(THREE.AdditiveBlending)
      light.getColorAt(0, rendered)
      expect(rendered.g).toBeGreaterThan(0)
      light.getColorAt(1, rendered)
      expect(rendered.r).toBeGreaterThan(0)
    } finally {
      pulses.dispose()
    }
  })

  it('sorts submerged fauna and motes as underwater batches until disposal', () => {
    const scene = new THREE.Scene()
    const fauna = new AbyssalFauna(scene, { heightAt: () => -20 }, new THREE.PerspectiveCamera())
    const motes = new Motes(scene)
    const bubbles = new UnderwaterBubbles(scene, {size:100, heightAt:()=>-20}, new THREE.PerspectiveCamera())
    const batches = [...fauna.meshes, motes.mesh, bubbles.mesh]
    try {
      for (const mesh of batches) {
        expect(trackedAcrossWater().get(mesh)).toBe('below')
        expect(orderFor(mesh.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      }
    } finally {
      fauna.dispose()
      motes.dispose()
      bubbles.dispose()
    }
    for (const mesh of batches) expect(trackedAcrossWater().has(mesh)).toBe(false)
  })

  it('warms the octopus shade and draws it under the water until the reef is gone', () => {
    const group = new THREE.Group(), palette = seaSkin(true), batch = new FaunaBatch()
    const reef = new ReefDwellers(group, { mobile: true, batch, palette, random: randomStream(1) }, true)
    const shade = group.getObjectByName('Octopus shade') as THREE.InstancedMesh
    try {
      batch.build(group, palette.fur, palette.polished, false)
      expect(reef.meshes).toContain(shade)
      expect(trackedAcrossWater().get(shade)).toBe('below')
      expect(orderFor(shade.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
      expect((shade.material as THREE.Material).depthWrite).toBe(false)
    } finally {
      reef.dispose()
      batch.dispose()
      palette.dispose()
    }
    expect(trackedAcrossWater().has(shade)).toBe(false)
  })

  it('sorts whale shark bubble rings as an underwater batch until disposal, and draws the bodies opaque (#717)', () => {
    const scene = new THREE.Scene()
    const sharks = new WhaleSharks(scene, {
      plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }), roomTime: () => 0, eye: out => out.set(0, 0, 0),
      people: () => [], towed: () => false, game: {},
    }, null)
    try {
      expect(trackedAcrossWater().get(sharks.bubbles)).toBe('below')
      expect(orderFor(sharks.bubbles.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
      expect(sharks.bubbles.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      for (const mesh of sharks.meshes) {
        if (mesh === sharks.bubbles) continue
        expect((mesh.material as THREE.Material).transparent).toBe(false)
      }
    } finally {
      sharks.dispose()
    }
    expect(trackedAcrossWater().has(sharks.bubbles)).toBe(false)
  })

  it('draws translucent crystal spires as underwater batches, and none with the preview off (#314)', async () => {
    // Bugs this catches: a translucent spire painted on top of the sea from the air (drawn after
    // the water), one left registered after its reef is rebuilt or freed, and the production
    // reef changing because the preview exists.
    await initPhysics()
    applyPlanet('archipelago', 17)
    const data = sharedTerrain(17, currentTerrainSettings())
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const meshesOf = (): THREE.InstancedMesh[] => {
      const out: THREE.InstancedMesh[] = []
      scene.traverse(o => { if ((o as THREE.InstancedMesh).isInstancedMesh) out.push(o as THREE.InstancedMesh) })
      return out
    }
    const see = (m: THREE.Mesh): THREE.Material => m.material as THREE.Material
    const tracked = trackedAcrossWater().size
    params.set(crystalTranslucency.def.id, 0)
    const reef = new BenthicReef(scene, world, new HeightSampler(data))
    try {
      // Off, as production ships: every reef mesh opaque, nothing registered, no spire batch.
      const shipped = meshesOf()
      expect(shipped.length).toBeGreaterThan(0)
      expect(shipped.filter(m => see(m).transparent)).toHaveLength(0)
      expect(shipped.filter(m => m.name === 'benthic-crystal')).toHaveLength(0)
      expect(trackedAcrossWater().size).toBe(tracked)
      const colliders = world.colliders.len()

      params.set(crystalTranslucency.def.id, 1)
      reef.update()
      const spires = meshesOf().filter(m => see(m).transparent)
      expect(spires.length).toBeGreaterThan(0)
      // Nothing else in the reef turned transparent, and each spire batch stands in an opaque rock batch.
      expect(spires.every(m => m.name === 'benthic-crystal')).toBe(true)
      expect(meshesOf().length).toBe(shipped.length + spires.length)
      // The physics never hears of the preview: the same colliders, so every player meets the same reef.
      expect(world.colliders.len()).toBe(colliders)
      for (const mesh of spires) {
        expect(trackedAcrossWater().get(mesh)).toBe('below')
        expect(mesh.renderOrder).toBe(CRYSTAL_RENDER_ORDER)
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        expect(orderFor(mesh.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
        // One side and depth written: no hollow shell, and spires never draw through one another out of order.
        expect(see(mesh).depthWrite).toBe(true)
        expect(see(mesh).side).toBe(THREE.FrontSide)
        const rock = meshesOf().find(m => !see(m).transparent && m.instanceMatrix.count === mesh.instanceMatrix.count &&
          m.instanceMatrix.array.every((v, i) => v === mesh.instanceMatrix.array[i]))
        expect(rock, 'the host rock under these spires').toBeDefined()
      }

      // Off again in the same world: the spires go and take their registrations with them.
      params.set(crystalTranslucency.def.id, 0)
      reef.update()
      expect(meshesOf().filter(m => see(m).transparent)).toHaveLength(0)
      expect(meshesOf().length).toBe(shipped.length)
      expect(trackedAcrossWater().size).toBe(tracked)

      params.set(crystalTranslucency.def.id, 1)
      reef.update()
      expect(trackedAcrossWater().size).toBeGreaterThan(tracked)
    } finally {
      reef.dispose()
      params.set(crystalTranslucency.def.id, crystalTranslucency.def.default)
    }
    expect(trackedAcrossWater().size).toBe(tracked)
  })

  it('keeps grapple ground drape on seabed under transparent water, but on top of lava and ice', () => {
    const waterTerrain: GrappleSurfaceTerrain = {
      heightAt: () => -6,
      renderHeightAt: () => -6,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'water',
    }
    expect(grappleGroundHeight(waterTerrain, 10, 20)).toBe(-6)

    const lavaTerrain: GrappleSurfaceTerrain = {
      heightAt: () => -6,
      renderHeightAt: () => -6,
      liquidHeightAt: () => 0,
      liquidKindAt: () => 'lava',
    }
    expect(grappleGroundHeight(lavaTerrain, 10, 20)).toBe(0)

    const iceTerrain: GrappleSurfaceTerrain = {
      heightAt: () => 0,
      renderHeightAt: () => -6,
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => null,
      surfaceAt: () => 'ice',
    }
    expect(grappleGroundHeight(iceTerrain, 10, 20)).toBe(0)
  })

  it('shifts dry-land transparent parts below water when camera is submerged', () => {
    const across = new AcrossSurface()
    const dryPart = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ transparent: true }))
    dryPart.renderOrder = 2

    // Camera underwater (sea at y = 0), part hovering at y = 8 above dry land (surface = -Infinity).
    across.begin(true, () => -Infinity, 0)
    across.place(dryPart, 8, -Infinity)
    expect(dryPart.renderOrder).toBe(2 - BELOW_WATER_SHIFT)
    expect(dryPart.renderOrder).toBeLessThan(WATER_RENDER_ORDER)

    // Back in air: dry land returns to its base renderOrder.
    across.begin(false, () => -Infinity, -Infinity)
    across.place(dryPart, 8, -Infinity)
    expect(dryPart.renderOrder).toBe(2)

    dryPart.geometry.dispose()
    ;(dryPart.material as THREE.Material).dispose()
  })

  it('skips splitAcrossWater meshes and sorts visitOrigin by root origin', () => {
    const across = new AcrossSurface()
    const splitMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ transparent: true }))
    splitMesh.renderOrder = 4
    splitMesh.userData.splitAcrossWater = true

    const markerRoot = new THREE.Group()
    markerRoot.position.set(0, -3, 0)
    // Offset geometry high above origin so bounding-sphere center would sit above water y = 0.
    const tallGeo = new THREE.BoxGeometry(1, 20, 1).translate(0, 10, 0)
    const tallMesh = new THREE.Mesh(tallGeo, new THREE.MeshBasicMaterial({ transparent: true }))
    tallMesh.renderOrder = 10
    markerRoot.add(tallMesh)
    markerRoot.updateMatrixWorld(true)

    across.begin(false, () => 0, 0)
    across.visit(splitMesh)
    expect(splitMesh.renderOrder).toBe(4)

    across.visitOrigin(markerRoot)
    expect(tallMesh.renderOrder).toBe(10 - BELOW_WATER_SHIFT)
    expect(tallMesh.renderOrder).toBeLessThan(WATER_RENDER_ORDER)

    splitMesh.geometry.dispose()
    ;(splitMesh.material as THREE.Material).dispose()
    tallGeo.dispose()
    ;(tallMesh.material as THREE.Material).dispose()
  })

  it('gates beyond-water clone visibility on live water surface state', () => {
    const parent = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent: true }))
    const beyond = new THREE.Mesh(parent.geometry, new THREE.MeshBasicMaterial({ transparent: true }))
    const detach = attachWaterHalf(parent, beyond, 3)

    expect(parent.userData.splitAcrossWater).toBe(true)
    expect(beyond.userData.splitAcrossWater).toBe(true)
    expect(beyond.renderOrder).toBe(orderFor(3, true))
    expect(beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(hasWaterSplit()).toBe(false)
    expect(beyond.visible).toBe(false)

    setWaterSplitSurface(true, 0, true)
    syncWaterHalves()
    expect(hasWaterSplit()).toBe(true)
    expect(beyond.visible).toBe(true)

    setWaterSplitSurface(false, -1e9, false)
    syncWaterHalves()
    expect(hasWaterSplit()).toBe(false)
    expect(beyond.visible).toBe(false)

    detach()
    expect(parent.children).toHaveLength(0)
    parent.geometry.dispose()
    ;(parent.material as THREE.Material).dispose()
    ;(beyond.material as THREE.Material).dispose()
  })

  it('partitions fragments cleanly across water surface from both above and below', () => {
    expect(beyondSurface(-1, 0, 0)).toBe(1)
    expect(beyondSurface(1, 0, 0)).toBe(0)
    expect(beyondSurface(-1, 0, 1)).toBe(0)
    expect(beyondSurface(1, 0, 1)).toBe(1)
    expect(beyondSurface(0, 0, 0) + beyondSurface(0, 0, 1)).toBeCloseTo(1, 6)
  })

  it('equips every global transparent batch with a beyond-water child below WATER_RENDER_ORDER and cleans up', () => {
    const scene = new THREE.Scene()
    const game = { scene } as unknown as Game
    setWaterSplitSurface(true, 0, true)

    const tether = new TetherLook(game)
    expect(tether.cord.renderOrder).toBe(3)
    expect(tether.cordBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(tether.cord.material).toBe(tether.cordBeyond.material)
    expect(tether.cordBeyond.userData.waterFarHalf).toBe(true)
    expect(tether.sparks.renderOrder).toBe(4)
    expect(tether.sparksBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(tether.sparks.material).toBe(tether.sparksBeyond.material)
    expect(tether.sparksBeyond.userData.waterFarHalf).toBe(true)
    tether.dispose()

    const plume = new JetPlume(MK2_FITTINGS)
    expect(plume.mesh.renderOrder).toBe(2)
    expect(plume.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(plume.mesh.material).toBe(plume.beyond.material)
    expect(plume.beyond.userData.waterFarHalf).toBe(true)
    plume.dispose()

    const shield = new ZorbShield(scene)
    expect(shield.mesh.renderOrder).toBe(2)
    expect(shield.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(shield.mesh.material).toBe(shield.beyond.material)
    expect(shield.beyond.userData.waterFarHalf).toBe(true)
    // The fast morph's shell (#226) splits across the surface the same way.
    expect(shield.morph.renderOrder).toBe(2)
    expect(shield.morphBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(shield.morph.material).toBe(shield.morphBeyond.material)
    expect(shield.morphBeyond.userData.waterFarHalf).toBe(true)
    void ZorbBall
    shield.dispose()

    const lift = new LiftFieldLook(game)
    const fieldMesh = lift.create()
    const fieldBeyond = fieldMesh.children[0] as THREE.Mesh
    expect(fieldBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(fieldMesh.material).toBe(fieldBeyond.material)
    expect(fieldBeyond.userData.waterFarHalf).toBe(true)
    ;(fieldMesh.userData.detachWaterHalf as () => void)()
    lift.dispose()

    const particles = new ParticleBatch(4, dustSprite, true, 1)
    expect(particles.mesh.renderOrder).toBe(4)
    expect(particles.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(particles.mesh.material).toBe(particles.beyond.material)
    expect(particles.beyond.userData.waterFarHalf).toBe(true)
    particles.dispose()

    const ribbons = new RibbonBatch(4, undefined, true, 1, { facing: true, keepLive: true })
    expect(ribbons.mesh.renderOrder).toBe(2)
    expect(ribbons.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(ribbons.mesh.material).toBe(ribbons.beyond.material)
    expect(ribbons.beyond.userData.waterFarHalf).toBe(true)
    ribbons.dispose()

    const pester = new PesterCloud()
    expect(pester.hazeBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(pester.lightBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(pester.haze.material).toBe(pester.hazeBeyond.material)
    expect(pester.light.material).toBe(pester.lightBeyond.material)
    expect(pester.hazeBeyond.userData.waterFarHalf).toBe(true)
    expect(pester.lightBeyond.userData.waterFarHalf).toBe(true)
    pester.dispose()

    const pulses = new ImpactPulses(game)
    expect(scene.children).toHaveLength(2)
    for (const child of scene.children) {
      const m = child.children[0] as THREE.Mesh
      expect(m.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    }
    pulses.dispose()
    expect(scene.children).toHaveLength(0)

    const sparks = new SparkBatch(4, 'test-sparks')
    expect(sparks.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(sparks.mesh.material).toBe(sparks.beyond.material)
    expect(sparks.beyond.userData.waterFarHalf).toBe(true)
    sparks.dispose()

    // Plasma Thunder's fireworks draw their stars with the incandescent look (#294).
    for (const solid of [false, true]) {
      const stars = new SparkBatch(4, 'test-stars', solid, true)
      expect(stars.mesh.userData.splitAcrossWater).toBe(true)
      expect(stars.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
      expect(stars.mesh.material).toBe(stars.beyond.material)
      expect(stars.beyond.userData.waterFarHalf).toBe(true)
      stars.dispose()
    }

    // And its charge funnel: one batch for every charging vehicle, split per fragment.
    const charge = new ChargeField(game)
    expect(scene.children).toEqual([charge.mesh])
    expect(charge.mesh.userData.splitAcrossWater).toBe(true)
    expect(charge.beyond.userData.splitAcrossWater).toBe(true)
    expect(charge.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(charge.mesh.material).toBe(charge.beyond.material)
    expect(charge.beyond.userData.waterFarHalf).toBe(true)
    charge.dispose()
    expect(scene.children).toHaveLength(0)

    const scorches = new ScorchMarks()
    expect(scorches.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(scorches.mesh.material).toBe(scorches.beyond.material)
    expect(scorches.beyond.userData.waterFarHalf).toBe(true)
    scorches.dispose()

    // Headlamp glare (#304): one instanced batch for every vehicle, split like the beams.
    const lamps = new HeadlampBatch()
    expect(lamps.glare.renderOrder).toBe(GLARE_ORDER)
    expect(lamps.glareBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(lamps.glare.material).toBe(lamps.glareBeyond.material)
    expect(lamps.glareBeyond.userData.waterFarHalf).toBe(true)
    lamps.dispose()

    const glow = new GroundGlow(game)
    glow.build(1)
    const meshes = Array.from(glow.precompileMeshes())
    expect(meshes.length).toBe(6)
    expect(meshes.filter(m => m.renderOrder < WATER_RENDER_ORDER)).toHaveLength(3)
    glow.dispose()

    expect(scene.children).toHaveLength(0)
  })
})

describe('player base glass under the sea (#542)', () => {
  afterEach(() => { params.set(seabedDome.def.id, seabedDome.def.default) })

  const FLOOR = -40
  const world = { look: 0, ground: () => FLOOR }
  const piece = (k: string): BuildPiece => ({ id: 1, k, x: 0, y: FLOOR, z: 0, r: 0, s: 1, g: 1 })

  /** The base's glass as SpaceBaseSystem draws it: its own mesh, order 3, at the placement. */
  function glassOf(k: string) {
    const [placement] = new PlacementCache().placements({ v: 1, n: 2, pieces: [piece(k)] }, world)
    const geometry = buildGlassBuffer(buildSpaceBaseGeometry(placement.plan!, 1, true, () => 0))!
    const glass = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true }))
    glass.renderOrder = 3
    const root = new THREE.Group()
    root.position.set(placement.x, placement.y, placement.z)
    root.add(glass)
    root.updateMatrixWorld(true)
    return { placement, root, glass }
  }

  it('sorts a seabed dome\'s glass against the sea from both sides of the surface', () => {
    params.set(seabedDome.def.id, true)
    const { placement, root, glass } = glassOf('seabed')
    expect(glassAcrossMode(placement, false)).toBe('auto')
    // The shallowest sea the piece may be placed in: the glass is wholly under it.
    const sea = FLOOR + seabedDepthNeeded(0)
    glass.geometry.computeBoundingBox()
    expect(FLOOR + glass.geometry.boundingBox!.max.y).toBeLessThan(sea)
    const across = new AcrossSurface()
    // From the air above the sea: the glass is beyond the water and draws before it.
    across.begin(false, () => sea, sea)
    across.tree(root)
    expect(glass.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    // From inside the dome, under the sea: the glass is on the camera's side and draws after the
    // sea's underside, so the underside never paints over it.
    across.begin(true, () => sea, sea)
    across.tree(root)
    expect(glass.renderOrder).toBe(3)
    expect(glass.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    glass.geometry.dispose()
    ;(glass.material as THREE.Material).dispose()
  })

  it('keeps a base on land sorted as above the water', () => {
    const [placement] = new PlacementCache().placements({ v: 1, n: 2, pieces: [piece('terrace')] }, world)
    expect(placement.underSea).toBeUndefined()
    expect(glassAcrossMode(placement, false)).toBe('above')
  })
})
