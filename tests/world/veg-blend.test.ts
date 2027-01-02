/**
 * Plants blended into the ground (issue #330, `terrain.vegBlend`). Each test names the fault a
 * player would see if it failed. None pins a tuned number: thresholds come from the module's
 * own constants and the registry.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import { vegBacklight, vegBlend, vegContactShade, vegRootBlend, vegSeat } from '../../shared/previewParams'
import { GroundReader } from '../../src/world/terrain/clipmapField'
import { FootColour } from '../../src/world/terrain/footColour'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { SPECIES } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { recordSierraErraticContacts } from '../../src/world/terrain/sceneryFootprints'
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import {
  CLUMP_SHADE_TOP, PUDDLE_CELL, PUDDLE_N, PUDDLE_REACH, PlantLighting, PuddleField, bedShare, blendU, clumpShade, puddleDepth, puddleRadius, puddles, rootMix, seatDrop,
  seatU, setFootGround, syncVegBlend, tipLight,
} from '../../src/world/terrain/vegBlend'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const TUNABLES = [vegRootBlend, vegContactShade, vegBacklight, vegSeat]

afterEach(() => {
  for (const p of [vegBlend, ...TUNABLES]) params.set(p.def.id, p.def.default)
  syncVegBlend()
})

/** Every node reachable from `node` by its children. */
function nodesOf(node: unknown): unknown[] {
  const seen = new Set<unknown>()
  ;(node as { traverse(cb: (n: unknown) => void): void }).traverse((n) => { seen.add(n) })
  return [...seen]
}

describe('plants blended into the ground (#330)', () => {
  it('is a world setting, and its sliders do nothing while it is off', () => {
    expect(vegBlend.def.scope).toBe('world')
    params.set(vegBlend.def.id, 0)
    for (const p of TUNABLES) params.set(p.def.id, p.def.max)
    expect(syncVegBlend()).toBe(false)
    // Off: no seat, no sink, no contact shade and no light through tips reach a shader.
    expect(blendU.value.x).toBe(0)
    expect(blendU.value.z).toBe(0)
    expect(blendU.value.w).toBe(0)
    expect(seatU.value.x).toBe(0)
    expect(seatU.value.y).toBe(0)
    params.set(vegBlend.def.id, 1)
    expect(syncVegBlend()).toBe(true)
    expect(blendU.value.x).toBe(1)
    expect(seatU.value.y).toBeCloseTo(vegSeat.def.max! * 0.01, 9)
  })

  // Bug: a dark or plant-coloured line where every blade meets bright sand (the shipped cover
  // shaded the root itself to 55 percent).
  it('makes a root exactly the ground: none of the plant, and no shade, whatever the sliders', () => {
    for (const reach of [0, 0.5, 1, 2]) {
      expect(rootMix(0, reach)).toBe(0)
      expect(rootMix(1, reach)).toBe(1)
      // The plant's colour never goes back toward the ground on the way up.
      let last = 0
      for (let own = 0; own <= 1.0001; own += 0.02) {
        const m = rootMix(Math.min(1, own), reach)
        expect(m).toBeGreaterThanOrEqual(last - 1e-12)
        last = m
      }
    }
    for (const density of [0, 0.3, 1]) for (const strength of [0, 1, 2]) expect(clumpShade(0, density, strength)).toBe(1)
  })

  // Bug: a lone blade on open sand wears the shade of a thicket, or a thicket's shade reaches its tips.
  it('shades only dense growth, just above the root, and never to black', () => {
    for (let h = 0; h <= 0.6; h += 0.01) {
      expect(clumpShade(h, 0, 2)).toBe(1)
      const s = clumpShade(h, 1, 2)
      expect(s).toBeGreaterThan(0)
      expect(s).toBeLessThanOrEqual(1)
      if (h >= CLUMP_SHADE_TOP) expect(s).toBe(1)
    }
    // Denser growth is never lighter.
    for (let h = 0.01; h < CLUMP_SHADE_TOP; h += 0.02) expect(clumpShade(h, 1)).toBeLessThanOrEqual(clumpShade(h, 0.4))
  })

  // Bug: the outer blades of a wide tuft hover over the downhill side of a steep slope.
  it('seats every root vertex on the slope under it, sunk by the set depth', () => {
    const sink = vegSeat.def.default * 0.01
    expect(seatDrop(0, 0, 0.3, 0.9, 0.3, sink)).toBeCloseTo(-sink, 12)
    expect(seatDrop(0.4, -0.3, 0, 1, 0, sink)).toBeCloseTo(-sink, 12)
    let seed = 7
    const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 }
    for (let k = 0; k < 400; k++) {
      // Ground cover grows where the ground's normal is within 0.84 of upright (groundcover.ts).
      const tilt = Math.acos(0.84 + 0.16 * rnd()), around = rnd() * Math.PI * 2
      const nx = Math.sin(tilt) * Math.cos(around), nz = Math.sin(tilt) * Math.sin(around), ny = Math.cos(tilt)
      const ox = (rnd() - 0.5) * 1.2, oz = (rnd() - 0.5) * 1.2
      const dy = seatDrop(ox, oz, nx, ny, nz, sink)
      // Lifted back by the sink, the vertex lies on the plane through the foot: n . v = 0.
      expect(nx * ox + ny * (dy + sink) + nz * oz).toBeCloseTo(0, 9)
      expect(Number.isFinite(dy)).toBe(true)
    }
    // Downhill of the foot a root goes down, uphill it goes up.
    expect(seatDrop(0.3, 0, 0.4, 0.9, 0, 0)).toBeLessThan(0)
    expect(seatDrop(-0.3, 0, 0.4, 0.9, 0, 0)).toBeGreaterThan(0)
  })

  // Bug: half the blades of a tuft go dark under a low sun because a back face's normal points down.
  it('lights both faces of a blade with the ground\'s upward normal, and tips let light through', () => {
    applyPlanet('badlands', 5)
    const data = sharedTerrain(5, currentTerrainSettings())
    const pad = data.layout.spawns[0]
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(pad.x + 60, 0, pad.z + 40)
    const scene = new THREE.Scene(), look = createTerrainMaterial()
    const cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, look)
    try {
      cover.sliceMs = Infinity
      cover.update()
      const meshes = (scene.getObjectByName('groundcover')!.children as THREE.Mesh[]).filter((m) => m.name !== 'fireflies')
      expect(meshes.length).toBeGreaterThan(0)
      for (const mesh of meshes) {
        const m = mesh.material as THREE.MeshStandardNodeMaterial
        expect(m.side).toBe(THREE.DoubleSide)
        // The normal is the ground's, per plant, the same for both faces: nothing in it asks
        // which face is being drawn. (three r187 does not flip a material's own normalNode on
        // back faces; this holds that a later edit does not add a flip either.)
        const nodes = nodesOf(m.normalNode)
        expect(nodes.some((n) => (n as { isFrontFacingNode?: boolean }).isFrontFacingNode)).toBe(false)
        expect(nodes.some((n) => (n as { _attributeName?: string })._attributeName === 'aGround')).toBe(true)
        expect(m.setupLightingModel()).toBeInstanceOf(PlantLighting)
      }
    } finally { cover.dispose(); look.dispose() }
    // A root is lit exactly as the ground is; a tip gains light and never loses any.
    for (let nl = -1; nl <= 1; nl += 0.1) for (let behind = -1; behind <= 1; behind += 0.25) {
      expect(tipLight(0, nl, behind, 2)).toBe(0)
      expect(tipLight(1, nl, behind)).toBeGreaterThanOrEqual(0)
    }
    // Low sun in front of the camera: a tip glows more than with the same sun behind the camera.
    expect(tipLight(1, 0.1, 0.95)).toBeGreaterThan(tipLight(1, 0.1, -0.95))
    // A sun overhead already lights the blade through the ground's normal: nothing is wrapped on.
    expect(tipLight(1, 1, 0)).toBeCloseTo(0, 12)
  })

  // Bug: shade on the ground in the wrong place, doubled into black between neighbours, or
  // left behind from another part of the world after the camera has moved on.
  it('draws a soft shade at a plant\'s foot that fades to nothing at its edge and never adds up', () => {
    const field = new PuddleField()
    try {
      field.begin(1000, -2000)
      field.splat(1000.3, -2000.2, 1, 1)
      const r = puddleRadius(1)
      expect(field.valueAt(1000.3, -2000.2)).toBeGreaterThan(0.6)
      expect(field.valueAt(1000.3 + r + 0.2, -2000.2)).toBe(0)
      expect(field.valueAt(1000.3, -2000.2 - r - 0.2)).toBe(0)
      // Shallower toward the edge.
      expect(field.valueAt(1000.3 + r * 0.5, -2000.2)).toBeLessThan(field.valueAt(1000.3, -2000.2))
      // A neighbour does not deepen the shade already there.
      const before = field.valueAt(1000.3, -2000.2)
      field.splat(1000.35, -2000.2, 1, 1)
      expect(field.valueAt(1000.3, -2000.2)).toBeLessThanOrEqual(Math.max(before, 1))
      expect(Math.max(...field.data)).toBeLessThanOrEqual(255)
      // A plant beyond the map's reach is not drawn (it would land on another place's texels).
      const sum = field.data.reduce((a, b) => a + b, 0)
      field.splat(1000 + PUDDLE_REACH + 3, -2000, 1, 1)
      expect(field.data.reduce((a, b) => a + b, 0)).toBe(sum)
      // A new pass forgets the old one.
      field.begin(1100, -2000)
      field.end()
      expect(field.data.every((v) => v === 0)).toBe(true)
    } finally { field.dispose() }
  })

  it('draws the visible edge of a large seat beyond the shade reach without wrapping across the map', () => {
    const field = new PuddleField()
    try {
      field.begin(0, 0)
      field.splat(PUDDLE_REACH + 1, 0, 1, 1)
      expect(field.data.some(v => v > 0)).toBe(false)
      field.splatFootprint(PUDDLE_REACH + 1, 0, 5, .4, 3)
      field.end()
      expect(field.valueAt(PUDDLE_REACH - 2, 0)).toBeGreaterThan(0)
      expect(field.valueAt(-PUDDLE_REACH, 0)).toBe(0)
    } finally { field.dispose() }
  })

  it('keeps seated Sierra roots and rocks shaded across quality changes and clears their shade on off or world swap', () => {
    const world = params.snapshot('world'), client = params.snapshot('client')
    applyPlanet('alpine', 5, { fresh: true })
    const data = generateTerrain(5, currentTerrainSettings(), { size: 128, resolution: 17, passes: [] })
    data.trees = Float32Array.of(-62, 1, 0, 1, SPECIES.alpineFir)
    recordSierraErraticContacts(data, [{ x: -57, y: 1, z: 0, sx: 2, sy: 1.4, sz: 1.5,
      yaw: 0, pitch: 0, roll: 0, radius: 2, variant: 0, solid: true, footMinY: 1 }])
    const sampler = new HeightSampler(data), camera = new THREE.PerspectiveCamera()
    camera.position.set(64, 3, 0)
    const cover = new GroundCover(new THREE.Scene(), sampler, camera)
    const end = vi.spyOn(puddles, 'end')
    // Both contacts wrap onto row zero. During a refresh valueAt reads the
    // unfinished pass, while the shader samples the last published bytes.
    const contacts = [66, 71]
    const published = (x: number) => puddles.data[Math.floor(x / PUDDLE_CELL) % PUDDLE_N]
    const expectClear = () => {
      expect(puddleDepth()).toBe(0)
      for (const x of contacts) {
        expect(published(x)).toBe(0)
        expect(puddles.valueAt(x, 0)).toBe(0)
      }
    }
    const finishPass = (mode: 'start' | 'refresh' | 'split' | 'new world') => {
      end.mockClear()
      for (let frame = 0; frame < 60; frame++) {
        if (mode === 'split' && frame === 0) {
          // Exhaust the first frame's budget even on a fast machine.
          let now = performance.now()
          const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
          try { cover.update(.2) } finally { clock.mockRestore() }
          expect(puddles.centreX).toBe(camera.position.x)
          expect(end).not.toHaveBeenCalled()
        } else cover.update(frame === 0 ? .2 : 1 / 60)
        if (mode === 'new world') {
          for (const x of contacts) expect(published(x)).toBe(0)
        } else if (mode !== 'start' || end.mock.calls.length) {
          expect(puddleDepth()).toBeGreaterThan(0)
          for (const x of contacts) expect(published(x)).toBeGreaterThan(0)
        }
        if (end.mock.calls.length) {
          for (const x of contacts) {
            if (mode === 'new world') expect(puddles.valueAt(x, 0)).toBe(0)
            else expect(puddles.valueAt(x, 0)).toBeGreaterThan(0)
          }
          return
        }
      }
      throw new Error('Contact shade did not publish within 60 updates')
    }
    try {
      for (const level of [1, 2, 3]) {
        cover.setLevel(level, 6)
        finishPass(level === 1 ? 'start' : 'refresh')
      }
      camera.position.x += 2
      finishPass('split')
      params.set(vegBlend.def.id, 0)
      cover.update()
      expectClear()
      params.set(vegBlend.def.id, 1)
      finishPass('start')
      params.set(vegContactShade.def.id, 0)
      cover.update()
      expectClear()
      params.set(vegContactShade.def.id, vegContactShade.def.default)
      finishPass('start')
      sampler.data = { ...data, settings: { ...data.settings, alpineRelief: 3 } }
      cover.rebuild()
      expectClear()
      finishPass('new world')
    } finally {
      end.mockRestore()
      cover.dispose()
      params.applySnapshot(world, 'preset')
      params.applySnapshot(client, 'preset')
    }
  })

  // Bug: the preview on, and lone plants have no shade under them; or the preview off, and the
  // ground still shows it.
  it('shades the ground under the plants round the camera only while the preview is on', () => {
    applyPlanet('badlands', 5)
    const data = sharedTerrain(5, currentTerrainSettings())
    const pad = data.layout.spawns[0]
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(pad.x + 60, 0, pad.z + 40)
    const scene = new THREE.Scene(), look = createTerrainMaterial()
    const cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, look)
    try {
      cover.sliceMs = Infinity
      params.set(vegBlend.def.id, 1)
      cover.update()
      // Every plant drawn within the map's reach has shade at its foot.
      let near = 0
      for (const mesh of scene.getObjectByName('groundcover')!.children as THREE.Mesh[]) {
        if (mesh.name === 'fireflies') continue
        const g = mesh.geometry as THREE.InstancedBufferGeometry, o = g.getAttribute('aOrigin')
        for (let k = 0; k < g.instanceCount; k++) {
          const x = o.getX(k), z = o.getZ(k)
          if (Math.hypot(x - camera.position.x, z - camera.position.z) > PUDDLE_REACH - 1) continue
          near++
          expect(puddles.valueAt(x, z)).toBeGreaterThan(0)
        }
      }
      expect(near).toBeGreaterThan(0)
      expect(puddles.centreX).toBe(camera.position.x)
      expect(puddleDepth()).toBeGreaterThan(0)
      // Off: the terrain and the roots read a depth of zero, whatever the map still holds.
      params.set(vegBlend.def.id, 0)
      cover.update()
      expect(puddleDepth()).toBe(0)
      // On again with the contact shade turned down to nothing: still zero.
      params.set(vegBlend.def.id, 1)
      params.set(vegContactShade.def.id, 0)
      cover.update()
      expect(puddleDepth()).toBe(0)
    } finally { cover.dispose(); look.dispose() }
  })

  // Bug: a kelp holdfast or a seagrass tuft is a green stump standing on sand; or the blend
  // costs the kelp its shared vertex buffer.
  it('roots seabed plants in the bed without giving up the kelp\'s shared buffer', () => {
    for (const band of [0.14, 0.3]) {
      // At and below the bed a plant is all bed; above the band it is all its own.
      expect(bedShare(0, band)).toBe(1)
      expect(bedShare(-0.18, band)).toBe(1)
      expect(bedShare(band, band)).toBe(0)
      expect(bedShare(band * 3, band)).toBe(0)
    }
    applyPlanet('archipelago', 1)
    snapSeaLevel()
    const data = sharedTerrain(1, currentTerrainSettings())
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), look = createTerrainMaterial()
    const life = new SeabedLife(scene, new HeightSampler(data), camera, undefined, look)
    try {
      life.setDrawDistance(240)
      params.set(vegBlend.def.id, 1)
      life.update()
      expect(blendU.value.x).toBe(1)
      type Kelp = THREE.Mesh<THREE.InstancedBufferGeometry>
      const kelp: Kelp[] = []
      const rooted = new Set<THREE.MeshStandardNodeMaterial>()
      const rootedSpecies = new Set<string>()
      scene.getObjectByName('seabed-life')!.traverse((o) => {
        if (o.name === 'seabed-kelp' || o.name === 'seabed-kelp-detail') kelp.push(o as Kelp)
        const m = (o as THREE.Mesh).material as THREE.MeshStandardNodeMaterial | undefined
        if (m && /kelp|seaweed|grass|lantern/.test(o.name)) {
          rooted.add(m)
          rootedSpecies.add(o.name)
        }
      })
      expect(kelp.length).toBeGreaterThan(8)
      // One buffer a kelp form for the whole sea, as before the blend.
      const buffers = new Set(kelp.map((m) => (m.geometry.getAttribute('position') as THREE.InterleavedBufferAttribute).data))
      expect(buffers.size).toBeLessThanOrEqual(2)
      // The blend added no per-vertex or per-plant data to the kelp.
      for (const m of kelp) {
        expect(Object.keys(m.geometry.attributes).sort()).toEqual(
          ['color', 'floraGlow', 'floraMorphCol', 'floraMorphNor', 'floraMorphPos', 'floraOrigin', 'floraSpin', 'floraSurf', 'floraTint', 'normal', 'position'])
      }
      // Rooted plants stay opaque and share one unified flora material across all seabed species.
      expect(rootedSpecies.size).toBeGreaterThan(1)
      expect(rooted.size).toBe(1)
      for (const m of rooted) {
        expect(m.transparent).toBe(false)
        expect(m.roughnessNode).toBeTruthy()
      }
    } finally { life.dispose(); look.dispose() }
  })

  it('specializes groundcover material on vegBlend and active ground biomes, rebuilding cleanly on transitions (#151)', () => {
    applyPlanet('badlands', 5)
    const data = sharedTerrain(5, currentTerrainSettings())
    const pad = data.layout.spawns[0]
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(pad.x + 60, 0, pad.z + 40)
    const scene = new THREE.Scene(), look = createTerrainMaterial()
    look.setLook(0, false, false, 1e6) // Archipelago (no alpine/snow/lava)
    params.set(vegBlend.def.id, 1)
    const cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, look)
    try {
      cover.sliceMs = Infinity
      cover.update()
      const mesh = (scene.getObjectByName('groundcover')!.children as THREE.Mesh[]).find((m) => m.name !== 'fireflies')!
      const mat = mesh.material as THREE.MeshStandardNodeMaterial
      // Its ground branches, whatever its plants add to the name (a kind that stands, #1451).
      expect(mat.customProgramCacheKey()).toMatch(/^groundcover:blend(:|$)/)
      const archName = mat.customProgramCacheKey()
      const archBlend = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(archBlend.vertex, archBlend.fragment, 'wgsl'), 'groundcover arch blend').toEqual([])

      // Switching to Alpine+Snow rebuilds groundcover shader with snow+alpine branches and bumps version.
      const v0 = mat.version
      look.setLook(2, false, false, 80)
      expect(mat.customProgramCacheKey()).toMatch(/^groundcover:blend-snow-alpine(:|$)/)
      const alpineName = mat.customProgramCacheKey()
      expect(alpineName, 'another ground, so another shader').not.toBe(archName)
      expect(mat.version).toBeGreaterThan(v0)
      const alpineBlend = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(alpineBlend.vertex, alpineBlend.fragment, 'wgsl'), 'groundcover alpine blend').toEqual([])
      expect(alpineBlend.vertex.length).toBeGreaterThan(archBlend.vertex.length)

      // A live change of the ground pack must not leave pale shingle on
      // the grass after the bank itself has switched to meadow (#1154).
      const previous = terrainPbrRocks.value
      const reader = new GroundReader()
      setFootGround({ reader, look })
      const read = vi.spyOn(FootColour.prototype, 'sampleGround')
      try {
        look.setLook(2, false, false, 80, false, true, 4)
        params.set(terrainPbrRocks.def.id, 1)
        const turf = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(turf.vertex, turf.fragment, 'wgsl')).toEqual([])
        // A flight into the meadow must connect the grass to the live ground
        // field, and leaving it must drop the old texture from the shader.
        expect(read).toHaveBeenCalled()
        const half = buildStages(mesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
        expect(shaderScopeErrors(half.vertex, half.fragment, 'wgsl')).toEqual([])
        const gl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(gl.vertex, gl.fragment, 'glsl')).toEqual([])
        const turfVersion = mat.version
        read.mockClear()
        params.set(terrainPbrRocks.def.id, 0)
        expect(mat.version).toBeGreaterThan(turfVersion)
        expect(buildStages(mesh, THREE.WGSLNodeBuilder).vertex).not.toBe(turf.vertex)
        expect(read).not.toHaveBeenCalled()
      } finally {
        read.mockRestore()
        params.set(terrainPbrRocks.def.id, previous)
        setFootGround(null)
        reader.dispose()
      }

      // Toggling terrain.vegBlend off rebuilds to compact plain shader (omits coverSurfaceF16/vPack/vMine).
      const v1 = mat.version
      look.setLook(0, false, false, 1e6)
      params.set(vegBlend.def.id, 0)
      expect(mat.customProgramCacheKey()).toMatch(/^groundcover:plain(:|$)/)
      expect([archName, alpineName], 'no blend, so another shader').not.toContain(mat.customProgramCacheKey())
      expect(mat.version).toBeGreaterThan(v1)
      const archPlain = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(archPlain.vertex, archPlain.fragment, 'wgsl'), 'groundcover arch plain').toEqual([])
      expect(archPlain.vertex.length).toBeLessThan(archBlend.vertex.length)
      expect(archPlain.fragment.length).toBeLessThan(archBlend.fragment.length)
    } finally { cover.dispose(); look.dispose() }
  })
})
