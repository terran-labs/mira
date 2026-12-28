/**
 * Build mode on a world with no bases of its own (#542, #408). What must stay true:
 *  - the covered entry preparation draws all four shared base materials even when the world shows
 *    no base, so the first piece a player places builds no pipeline in view;
 *  - every mesh any library piece or its preview puts on screen uses one of those materials, with
 *    the vertex data and shadow flags of a mesh that was prepared. Node has no GPU, so this is the
 *    pipeline's inputs compared, not a count of pipelines: that count is tools/gl-error-probe.mjs;
 *  - the stand-ins are never visible in play;
 *  - a world with no bases takes its own glass tint, not the last world's.
 */
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { PIECE_KINDS, PlacementCache, previewPlan, type BuildPiece, type BuildWorld } from '../../src/build/playerBase'
import { buildTileSize } from '../../src/build/tile'
import { ARCH_PALETTES, paletteForLook } from '../../src/world/architecture/grammar'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { applyPlanet } from '../../src/world/planets'
import { GroundTiles } from '../../src/world/terrain/groundTiles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)

function stage() {
  applyPlanet('desert', 1)
  const data = generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 0 })
  const sampler = new HeightSampler(data)
  const scene = new THREE.Scene()
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const system = new SpaceBaseSystem(scene, world, sampler, new THREE.PerspectiveCamera())
  const build: BuildWorld = { look: data.settings.look, ground: (x, z) => sampler.heightAt(x, z) }
  return { data, sampler, scene, world, system, build }
}

/** What decides a mesh's pipeline that this system controls: material, vertex data, shadows, instancing. */
function signature(mesh: THREE.Mesh): string {
  const g = mesh.geometry
  const attributes = Object.keys(g.attributes).sort().map(name => `${name}:${g.attributes[name].itemSize}`).join(',')
  const instanced = (g as THREE.InstancedBufferGeometry).isInstancedBufferGeometry === true
  return `${(mesh.material as THREE.Material).uuid}|${attributes}|index:${!!g.index}|receive:${mesh.receiveShadow}|instanced:${instanced}`
}
function meshesIn(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = []
  root.traverse(o => { if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh) })
  return out
}
function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false
  return true
}

describe('build mode on a world with no bases', () => {
  it('prepares all four shared materials, with stand-ins no player ever sees', () => {
    const { data, scene, world, system } = stage()
    try {
      expect(data.spaceBases?.length ?? 0).toBe(0)
      const prepared = [...system.precompileMeshes()]
      expect(prepared).toHaveLength(4)
      expect(new Set(prepared.map(m => (m.material as THREE.Material).uuid)).size).toBe(4)
      for (const mesh of prepared) {
        expect(mesh.geometry.getAttribute('position')?.count ?? 0, mesh.name).toBeGreaterThan(0)
        // In the scene, so the covered draw can reach it, and hidden unless that draw shows it.
        let top: THREE.Object3D = mesh
        while (top.parent) top = top.parent
        expect(top).toBe(scene)
        expect(shown(mesh)).toBe(false)
      }
      // Asking twice makes nothing new.
      expect([...system.precompileMeshes()]).toEqual(prepared)
    } finally { system.dispose(); world.free() }
  })

  it('draws every library piece and its preview with what was prepared', () => {
    const { sampler, scene, world, system, build } = stage()
    try {
      const prepared = [...system.precompileMeshes()]
      const known = new Set(prepared.map(signature))
      // The shadow pass draws a caster with pipelines of its own, made only for a stand-in that casts.
      const casting = new Set(prepared.filter(m => m.castShadow).map(signature))
      const standIns = new Set<THREE.Object3D>(prepared)
      let checked = 0
      for (const kind of PIECE_KINDS) {
        const x = 120, z = -80
        const span = kind.form === 'span'
        const piece: BuildPiece = {
          id: 1, k: kind.id, x, y: sampler.heightAt(x, z), z, r: 0.4, s: 1, g: 1, seed: 5,
          ...(span ? { x2: x + 40, y2: sampler.heightAt(x + 40, z) + 4, z2: z, g2: 1 as const } : {}),
        }
        system.setPreview(previewPlan(piece, build))
        system.setPlayerBases(new PlacementCache().placements({ v: 1, n: 2, pieces: [piece] }, build))
        for (const mesh of meshesIn(scene)) {
          if (standIns.has(mesh)) continue
          expect(known.has(signature(mesh)), `${kind.id}: ${mesh.name || mesh.parent?.name} is drawn with something not prepared`).toBe(true)
          if (mesh.castShadow) expect(casting.has(signature(mesh)), `${kind.id}: ${mesh.name || mesh.parent?.name} casts a shadow nothing prepared`).toBe(true)
          checked++
        }
        system.setPreview(null)
        system.setPlayerBases([])
      }
      expect(checked).toBeGreaterThan(PIECE_KINDS.length)
    } finally { system.dispose(); world.free() }
  })

  it('takes its own glass tint', () => {
    const { data, world, system } = stage()
    try {
      const tint = (system as unknown as { glassTint: { value: THREE.Color } }).glassTint.value
      expect(tint.getHex()).toBe(new THREE.Color(paletteForLook(data.settings.look).glass).getHex())
    } finally { system.dispose(); world.free() }
  })

  it('leaves the glass its colour when a brush stroke rebuilds the bases beside it', () => {
    const { data, sampler, world, system, build } = stage()
    try {
      const tint = (system as unknown as { glassTint: { value: THREE.Color } }).glassTint.value
      const plain = paletteForLook(data.settings.look).glass
      const palette = Object.values(ARCH_PALETTES).find(p => p.glass !== plain)!
      const [own] = new PlacementCache().placements({ v: 1, n: 2, pieces: [{ id: 1, k: 'garden', x: 120, y: sampler.heightAt(120, -80), z: -80, r: 0, s: 1, g: 1 }] }, build)
      data.spaceBases = [{ ...own, plan: { ...own.plan!, palette } }]
      system.rebuild()
      const was = tint.getHex()
      expect(was).toBe(new THREE.Color(palette.glass).getHex())
      // The ground changed somewhere else: this base keeps standing as it is.
      const standing = () => (system as unknown as { entries: { root: THREE.Object3D }[] }).entries.map(e => e.root)
      const roots = standing()
      system.rebuild(new GroundTiles(buildTileSize()))
      expect(standing()).toEqual(roots)
      expect(tint.getHex()).toBe(was)
    } finally { system.dispose(); world.free() }
  })
})
