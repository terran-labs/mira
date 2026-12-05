/**
 * Cross-water rendering invariants for energy grapples, dry-land fallback sorting, split
 * transparent batches, and refraction gate behavior.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, BELOW_WATER_SHIFT, trackedAcrossWater, orderFor } from '../../src/world/water/acrossSurface'
import { attachWaterHalf, beyondSurface, hasWaterSplit, resetWaterSplitSurface, setWaterSplitSurface, syncWaterHalves } from '../../src/world/water/sideOfSurface'
import { grappleGroundHeight, type GrappleSurfaceTerrain } from '../../src/weapons/bungee/drape'
import { TetherLook } from '../../src/weapons/bungee/tether'
import { JetPlume } from '../../src/vehicles/jetgen/JetPlume'
import { MK2_FITTINGS } from '../../src/vehicles/jetgen/shipped'
import { ZorbShield, ZorbBall } from '../../src/vehicles/zorb'
import { LiftFieldLook } from '../../src/weapons/yoink/field'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { PesterCloud } from '../../src/weapons/pester/cloud'
import { ImpactPulses } from '../../src/weapons/pulse'
import { SparkBatch } from '../../src/weapons/impact/SparkBatch'
import { ScorchMarks } from '../../src/weapons/impact/ScorchMarks'
import { AbyssalFauna } from '../../src/world/water/AbyssalFauna'
import { Motes } from '../../src/world/water/motes'
import { GroundGlow } from '../../src/weapons/fireworks/GroundGlow'
import { ChargeField } from '../../src/weapons/chargeField'

describe('underwater grapple drape and transparent effect water splits', () => {
  afterEach(() => {
    resetWaterSplitSurface()
  })

  it('sorts submerged fauna and motes as underwater batches until disposal', () => {
    const scene = new THREE.Scene()
    const fauna = new AbyssalFauna(scene, { heightAt: () => -20 }, new THREE.PerspectiveCamera())
    const motes = new Motes(scene)
    const batches = [...fauna.meshes, motes.mesh]
    try {
      for (const mesh of batches) {
        expect(trackedAcrossWater().get(mesh)).toBe('below')
        expect(orderFor(mesh.renderOrder, true)).toBeLessThan(WATER_RENDER_ORDER)
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
      }
    } finally {
      fauna.dispose()
      motes.dispose()
    }
    for (const mesh of batches) expect(trackedAcrossWater().has(mesh)).toBe(false)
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
    expect(tether.cord.material).not.toBe(tether.cordBeyond.material)
    expect(tether.sparks.renderOrder).toBe(4)
    expect(tether.sparksBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(tether.sparks.material).not.toBe(tether.sparksBeyond.material)
    tether.dispose()

    const plume = new JetPlume(MK2_FITTINGS)
    expect(plume.mesh.renderOrder).toBe(2)
    expect(plume.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(plume.mesh.material).not.toBe(plume.beyond.material)
    plume.dispose()

    const shield = new ZorbShield(scene)
    expect(shield.mesh.renderOrder).toBe(2)
    expect(shield.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(shield.mesh.material).not.toBe(shield.beyond.material)
    // The fast morph's shell (#226) splits across the surface the same way.
    expect(shield.morph.renderOrder).toBe(2)
    expect(shield.morphBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(shield.morph.material).not.toBe(shield.morphBeyond.material)
    void ZorbBall
    shield.dispose()

    const lift = new LiftFieldLook(game)
    const fieldMesh = lift.create()
    const fieldBeyond = fieldMesh.children[0] as THREE.Mesh
    expect(fieldBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(fieldMesh.material).not.toBe(fieldBeyond.material)
    ;(fieldMesh.userData.detachWaterHalf as () => void)()
    lift.dispose()

    const particles = new ParticleBatch(4, dustSprite, true, 1)
    expect(particles.mesh.renderOrder).toBe(4)
    expect(particles.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(particles.mesh.material).not.toBe(particles.beyond.material)
    particles.dispose()

    const ribbons = new RibbonBatch(4, undefined, true, 1, { facing: true, keepLive: true })
    expect(ribbons.mesh.renderOrder).toBe(2)
    expect(ribbons.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(ribbons.mesh.material).not.toBe(ribbons.beyond.material)
    ribbons.dispose()

    const pester = new PesterCloud()
    expect(pester.hazeBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(pester.lightBeyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(pester.haze.material).not.toBe(pester.hazeBeyond.material)
    expect(pester.light.material).not.toBe(pester.lightBeyond.material)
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
    expect(sparks.mesh.material).not.toBe(sparks.beyond.material)
    sparks.dispose()

    // Plasma Thunder's fireworks draw their stars with the incandescent look (#294).
    for (const solid of [false, true]) {
      const stars = new SparkBatch(4, 'test-stars', solid, true)
      expect(stars.mesh.userData.splitAcrossWater).toBe(true)
      expect(stars.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
      expect(stars.mesh.material).not.toBe(stars.beyond.material)
      stars.dispose()
    }

    // And its charge funnel: one batch for every charging vehicle, split per fragment.
    const charge = new ChargeField(game)
    expect(scene.children).toEqual([charge.mesh])
    expect(charge.mesh.userData.splitAcrossWater).toBe(true)
    expect(charge.beyond.userData.splitAcrossWater).toBe(true)
    expect(charge.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(charge.mesh.material).not.toBe(charge.beyond.material)
    charge.dispose()
    expect(scene.children).toHaveLength(0)

    const scorches = new ScorchMarks()
    expect(scorches.beyond.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
    expect(scorches.mesh.material).not.toBe(scorches.beyond.material)
    scorches.dispose()

    const glow = new GroundGlow(game)
    glow.build(1)
    const meshes = Array.from(glow.precompileMeshes())
    expect(meshes.length).toBe(6)
    expect(meshes.filter(m => m.renderOrder < WATER_RENDER_ORDER)).toHaveLength(3)
    glow.dispose()

    expect(scene.children).toHaveLength(0)
  })
})
