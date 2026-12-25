import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { freeRetired, RETIRE_FRAMES, type RetireRenderer } from '../../src/core/retire'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { setRole } from '../../src/vehicles/skins/showroom'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CyberLinkages } from '../../src/vehicles/cyber/cyberLinkages'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { OmegaLinkage } from '../../src/vehicles/omega/omegaLinkage'
import { JetPlume } from '../../src/vehicles/jetgen/JetPlume'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { MK2_FITTINGS, SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { NextHover } from '../../src/vehicles/hovergen/NextHover'
import { HOVER_DESIGNS } from '../../src/vehicles/hovergen/designs'
import { BUGGY_WHEELS } from '../../src/vehicles/MiraBuggy'

function flushRetired(): void {
  const renderer: RetireRenderer = { _objects: { _renderObjects: new Set() } }
  for (let i = 0; i < RETIRE_FRAMES + 1; i++) freeRetired(renderer)
}

function trackDispose(objects: readonly THREE.Object3D[]): Set<THREE.Object3D> {
  const disposed = new Set<THREE.Object3D>()
  for (const obj of objects) {
    obj.addEventListener('dispose', () => { disposed.add(obj) })
  }
  return disposed
}

function collectMeshes(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse(o => { if (o instanceof THREE.Mesh) out.push(o) })
  return out
}

const TEST_WHEELS = BUGGY_WHEELS

describe('fleet vehicle skins retire detached WebGPU meshes on dispose', () => {
  it('retires all MiraBuggySkin meshes including instanced tyres, canopy, and wing water halves', async () => {
    const skin = new MiraBuggySkin()
    await skin.ready
    const meshes = Array.from(new Set([...collectMeshes(skin.object), ...skin.coveredWingMeshes]))
    expect(meshes.length).toBeGreaterThan(5)
    const disposed = trackDispose(meshes)

    skin.dispose()
    skin.dispose()
    flushRetired()

    for (const mesh of meshes) {
      expect(disposed.has(mesh), `expected MiraBuggySkin mesh "${mesh.name}" to fire dispose`).toBe(true)
    }
  })

  it('retires showroom waterFarHalf clones when detaching showroom', () => {
    const root = new THREE.Group()
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x33ccff, transparent: true, opacity: 0.45 })
    setRole(canopyMat, 'canopy')
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), canopyMat)
    canopy.name = 'Canopy'
    root.add(canopy)

    const detach = applySharedPlainShowroom(root)
    const farHalves = canopy.children.filter(c => c.userData.waterFarHalf === true)
    expect(farHalves.length).toBe(1)
    const disposed = trackDispose(farHalves)

    detach()
    flushRetired()

    expect(disposed.has(farHalves[0])).toBe(true)
    canopy.geometry.dispose()
    canopyMat.dispose()
  })

  it('retires CyberLinkages instanced meshes and CyberSkin fallback meshes', () => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x444444 })
    const linkages = new CyberLinkages(
      TEST_WHEELS,
      { ground: 0.5, restHubY: 0.55, wall: 0.45, joint: 0.14 },
      { arm: mat, shock: mat, spring: mat, shaft: mat },
    )
    const linkMeshes = collectMeshes(linkages.object)
    expect(linkMeshes.length).toBeGreaterThan(0)
    const linkDisposed = trackDispose(linkMeshes)

    linkages.dispose()
    linkages.dispose()
    flushRetired()
    for (const mesh of linkMeshes) expect(linkDisposed.has(mesh)).toBe(true)
    mat.dispose()

    const cyberSkin = new CyberSkin(TEST_WHEELS)
    const cyberMeshes = collectMeshes(cyberSkin.object)
    expect(cyberMeshes.length).toBeGreaterThan(0)
    const cyberDisposed = trackDispose(cyberMeshes)

    cyberSkin.dispose()
    cyberSkin.dispose()
    flushRetired()
    for (const mesh of cyberMeshes) expect(cyberDisposed.has(mesh)).toBe(true)
  })

  it('retires OmegaBody, OmegaWheels, and OmegaLinkage meshes', () => {
    const body = new OmegaBody()
    const wheels = new OmegaWheels('road', 4)
    const linkage = new OmegaLinkage(4)
    const meshes = [
      ...collectMeshes(body.object),
      ...collectMeshes(wheels.object),
      ...collectMeshes(linkage.object),
    ]
    expect(meshes.length).toBeGreaterThan(4)
    const disposed = trackDispose(meshes)

    body.dispose()
    wheels.dispose()
    linkage.dispose()
    flushRetired()

    for (const mesh of meshes) {
      expect(disposed.has(mesh), `expected Omega mesh "${mesh.name}" to fire dispose`).toBe(true)
    }
  })

  it('retires JetPlume, NextJet, and NextHover meshes including shared-material beyond-water clones', () => {
    const plume = new JetPlume(MK2_FITTINGS)
    const jet = new NextJet(SHIPPED_JET)
    const hover = new NextHover(HOVER_DESIGNS[0])
    const meshes = [
      plume.mesh,
      plume.beyond,
      ...collectMeshes(jet.object),
      ...collectMeshes(hover.object),
    ]
    expect(meshes.length).toBeGreaterThan(4)
    const disposed = trackDispose(meshes)

    plume.dispose()
    plume.dispose()
    jet.dispose()
    hover.dispose()
    flushRetired()

    for (const mesh of meshes) {
      expect(disposed.has(mesh), `expected mesh "${mesh.name}" to fire dispose`).toBe(true)
    }
  })
})
