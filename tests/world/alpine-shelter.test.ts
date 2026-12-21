/**
 * The lakeside rock shelter (#762, caves/cliffShelter.ts), the first overhang cut into Alpine.
 *  - Revision 0 worlds are generated exactly as before. (A saved world's ground moving.)
 *  - On a revision 1 world one shelter is carved: only ever lowering the grid, never below the
 *    lake, clear of the pad and the animal homes, with no tree over its pit. (A cave under the pad,
 *    a pit in the lake, a fir growing through a roof.)
 *  - It stands at the foot of the basin's buttress, cut straight in, with no trunk in the sight line
 *    from the opening view to its mouth. (A shelter nobody sees from the lake.)
 *  - Its rock and collider build at both levels. (A shelter that draws nothing or cannot be touched.)
 */
import { afterAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sierraBasinPass } from '../../src/world/terrain/glacialBasin'
import { forestPass } from '../../src/world/terrain/forest'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/creatures/worldFauna/speciesSmall'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { buildAccessGrid, skyAccessAt } from '../../src/world/terrain/caves/skyAccess'
import { wrapDelta } from '../../shared/wrap'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function settings(seed: number, revision: number): TerrainSettings {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  return { ...currentTerrainSettings(), alpineRevision: revision }
}

describe('the Alpine lakeside shelter (#762)', () => {
  it('leaves revision 0 worlds exactly as they were', () => {
    const s = settings(373048, 0)
    const now = generateTerrain(373048, s)
    const before = generateTerrain(373048, s, { passes: [sierraBasinPass, forestPass] })
    expect(now.caverns ?? []).toHaveLength(0)
    expect(Buffer.from(now.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
    expect(Buffer.from(now.trees.buffer).equals(Buffer.from(before.trees.buffer))).toBe(true)
  })

  const seed = 373048
  const s = settings(seed, 1)
  const data: TerrainData = generateTerrain(seed, s)
  const plain = generateTerrain(seed, s, { passes: [sierraBasinPass, forestPass] })
  const shelter = (data.caverns ?? []).find(c => c.shelter)!

  it('carves one shelter on a revision 1 world, only ever down and never into the lake', () => {
    const shelters = (data.caverns ?? []).filter(c => c.shelter)
    expect(shelters).toHaveLength(1)
    expect(shelter.profile).toBe('karst-ledge')
    const n = data.resolution, half = data.size / 2, cell = data.cell
    let lowered = 0
    for (let i = 0; i < data.heights.length; i++) {
      expect(data.heights[i]).toBeLessThanOrEqual(plain.heights[i])
      if (data.heights[i] < plain.heights[i]) {
        const ix = i % n, iz = Math.floor(i / n)
        const wx = -half + ix * cell, wz = -half + iz * cell
        // Only check cells carved by the above-water shelter (submerged lake caves sit deeper underwater).
        if (Math.hypot(wrapDelta(wx, shelter.centreX, data.size), wrapDelta(wz, shelter.centreZ, data.size)) <= shelter.clearRadius + 16) {
          lowered++
          expect(data.heights[i], `cell ${i}`).toBeGreaterThan(0.5)
        }
      }
    }
    expect(lowered).toBeGreaterThan(10)
  })

  it('keeps clear of the pad, the animals and every tree', () => {
    const frame = sierraBasinFrame(data)
    const d = (x: number, z: number) => Math.hypot(wrapDelta(shelter.centreX, x, data.size), wrapDelta(shelter.centreZ, z, data.size))
    expect(d(frame.pad.x, frame.pad.z)).toBeGreaterThan(frame.pad.keepOut + shelter.clearRadius)
    for (const g of [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS]) {
      const h = homeIn(frame, g)
      expect(d(h.home.x, h.home.z), `home ${g.id}`).toBeGreaterThan(h.home.radius + h.reach + shelter.clearRadius)
    }
    // No tree stands over the carved pit (a fir through the roof), with a crown's room to spare.
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      expect(nearCavern(data, data.trees[i], data.trees[i + 2], 4), `tree ${i / TREE_STRIDE}`).toBe(false)
    }
  })

  it('stands at the foot of the basin\'s buttress, opening toward the pad, in clear sight of the opening view', () => {
    const frame = sierraBasinFrame(data)
    const b = frame.buttress!
    expect(b).toBeTruthy()
    // Along the buttress's face, at the foot of its sheer climb (30 to 60 m behind the frame's foot
    // point on these seeds), cut straight into it.
    const ax = wrapDelta(b.foot.x, shelter.x, data.size), az = wrapDelta(b.foot.z, shelter.z, data.size)
    const inward = -(ax * b.facing.x + az * b.facing.z), across = Math.abs(ax * b.facing.z - az * b.facing.x)
    expect(inward).toBeGreaterThan(-20)
    expect(inward).toBeLessThanOrEqual(90)
    expect(across).toBeLessThanOrEqual(b.width / 2)
    // Sized to the wall, with a roof deep enough to close the back.
    expect(shelter.tunnelHeight).toBeGreaterThanOrEqual(16)
    expect(shelter.length - shelter.portal).toBeGreaterThanOrEqual(1.2 * shelter.tunnelHeight - 1e-6)
    expect(shelter.dirX * -b.facing.x + shelter.dirZ * -b.facing.z).toBeGreaterThan(0.99)
    // No tall tree's trunk within 4 m of the sight line from the view's eye to the mouth (low
    // krummholz and shrubs may stand there: they hide nothing).
    const eye = frame.view.eye
    const sx = wrapDelta(eye.x, shelter.x, data.size), sz = wrapDelta(eye.z, shelter.z, data.size), l2 = sx * sx + sz * sz
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      if (data.trees[i + 4] === SPECIES.alpineKrum || data.trees[i + 4] === SPECIES.bush) continue
      const dx = wrapDelta(eye.x, data.trees[i], data.size), dz = wrapDelta(eye.z, data.trees[i + 2], data.size)
      const t = (dx * sx + dz * sz) / l2
      if (t <= 0 || t > 1) continue
      expect(Math.hypot(dx - sx * t, dz - sz * t), `tree ${i / TREE_STRIDE} at ${(t * 100).toFixed(0)}% of the sight line`).toBeGreaterThan(4)
    }
  })

  it('builds its rock and collider at both levels', () => {
    const report: string[] = []
    for (const voxel of [2, 1] as const) {
      const v = buildCavernVolume(data, shelter, voxel)
      expect(v.rock.indices.length).toBeGreaterThan(0)
      expect(v.collider.indices.length).toBeGreaterThan(0)
      report.push(`${voxel} m: rock ${v.rock.indices.length / 3}, ground ${v.ground.indices.length / 3}, collider ${v.collider.indices.length / 3} triangles, ${v.ms.toFixed(0)} ms`)
    }
    require('node:fs').mkdirSync('/tmp/mira762-shelter', { recursive: true })
    require('node:fs').writeFileSync('/tmp/mira762-shelter/volume.txt', `shelter at (${shelter.x.toFixed(0)}, ${shelter.z.toFixed(0)}) mouth ${(shelter.tunnelHalf * 2).toFixed(0)} x ${shelter.tunnelHeight.toFixed(0)} m, depth ${shelter.length.toFixed(0)} m, portal ${shelter.portal} m\n${report.join('\n')}\n`)
  })

  it('covers the rounded back cap of a wide shelter in sky access so the back wall stays shaded (#762)', () => {
    const grid = buildAccessGrid(data, shelter)
    const backS = shelter.length + shelter.tunnelHalf * 0.85
    const bx = shelter.x + shelter.dirX * backS
    const bz = shelter.z + shelter.dirZ * backS
    const access = skyAccessAt([grid], bx, shelter.y + shelter.tunnelHeight * 0.4, bz, 12, 0.03)
    expect(access).toBeLessThan(0.35)
  })
})

describe('cave insets share the clipmap ground program (#762)', () => {
  it('builds byte-identical shaders for a ring and an inset mesh, both precisions', async () => {
    const THREE = await import('three/webgpu')
    const { ClipmapField } = await import('../../src/world/terrain/clipmapField')
    const { createTerrainMaterial } = await import('../../src/world/terrain/material')
    const { createClipmapLattice } = await import('../../src/world/terrain/clipmapLattice')
    const { shaderF16Enabled } = await import('../../src/core/shaderF16')
    const { buildStages, shaderScopeErrors } = await import('../lib/shaderScope')
    const s = settings(373048, 1)
    const data = generateTerrain(373048, s)
    for (const f16 of [false, true]) {
      shaderF16Enabled.value = f16
      const field = new ClipmapField()
      field.update(data)
      const look = createTerrainMaterial(field.nodes())
      look.setLook(data.settings.look, false, false, 400, false, true, data.settings.alpineRelief)
      const lattice = createClipmapLattice()
      const ring = new THREE.BufferGeometry()
      ring.setAttribute('position', lattice.grid)
      ring.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array(lattice.grid.count * 4), 4))
      ring.setIndex(lattice.index)
      const inset = new THREE.BufferGeometry()
      inset.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 80, 0, 1, 80, 0, 0, 81, 0]), 3))
      inset.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1]), 4))
      inset.setIndex([0, 1, 2])
      const insetMesh = new THREE.Mesh(inset, look.material)
      insetMesh.userData.clipmapInset = true
      const a = buildStages(new THREE.Mesh(ring, look.material), THREE.WGSLNodeBuilder)
      const b = buildStages(insetMesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(b.vertex, b.fragment, 'wgsl'), `f16=${f16}`).toEqual([])
      expect(b.fragment).not.toMatch(/Recursion detected/)
      expect(b.vertex === a.vertex, `f16=${f16} vertex`).toBe(true)
      expect(b.fragment === a.fragment, `f16=${f16} fragment`).toBe(true)
    }
    shaderF16Enabled.value = false
  })

  it('gives mobile cavern-ground and cavern-outer-rock clipmap insets receiveShadow=true and castShadow=false so they share the single terrain pipeline', async () => {
    const THREE = await import('three/webgpu')
    const { HeightSampler } = await import('../../src/world/terrain/sampler')
    const { Caverns } = await import('../../src/world/terrain/caves/Caverns')
    const { createTerrainMaterial } = await import('../../src/world/terrain/material')
    const { createCaveRock } = await import('../../src/world/terrain/caves/rockMaterial')
    const { qualityProfile } = await import('../../src/core/quality')
    const { params } = await import('../../shared/params')

    const prevProfile = qualityProfile.value
    params.set(qualityProfile.def.id, 1) // mobile
    const s = settings(373048, 1)
    const data = generateTerrain(373048, s)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const look = createTerrainMaterial()
    const clipMat = new THREE.MeshStandardNodeMaterial({ name: 'terrain-clipmap-stub' })
    const caveRock = createCaveRock(look)
    const fakeWorld = {} as unknown as import('@dimforge/rapier3d-compat').World
    const caverns = new Caverns(scene, fakeWorld, sampler, camera, look, caveRock, true, false, () => clipMat)
    try {
      const groundMeshes: InstanceType<typeof THREE.Mesh>[] = []
      const outerMeshes: InstanceType<typeof THREE.Mesh>[] = []
      for (const mesh of caverns.precompileMeshes()) {
        if (mesh.name.startsWith('cavern-ground-')) groundMeshes.push(mesh)
        if (mesh.name.startsWith('cavern-outer-rock-')) outerMeshes.push(mesh)
      }
      expect(groundMeshes.length).toBeGreaterThan(0)
      expect(outerMeshes.length).toBeGreaterThan(0)
      for (const mesh of [...groundMeshes, ...outerMeshes]) {
        expect(mesh.material, mesh.name).toBe(clipMat)
        expect(mesh.receiveShadow, `${mesh.name} receiveShadow`).toBe(true)
        expect(mesh.castShadow, `${mesh.name} castShadow`).toBe(false)
      }
    } finally {
      caverns.dispose()
      caveRock.dispose()
      clipMat.dispose()
      look.dispose()
      params.set(qualityProfile.def.id, prevProfile)
    }
  })
})
