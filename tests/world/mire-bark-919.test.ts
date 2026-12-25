/**
 * The Mire's trunks and star-blooms on its wetland shore (#919, terrain.mireWetland).
 *
 * The bugs this catches: the shore is painted anew and the trunks keep the old soil's colour, so every tree on
 * the pale crust stands in a green-brown sleeve; turning the shore on or off in play leaves the plants in the
 * other one's colours; a plant that no longer draws, because its shader took one input too many; and a phone in
 * Alpine that compiles, for every conifer, a shore it can never see.
 *
 * Both colours are worked out from the shaders' own nodes: the ground's as the foot of a trunk reads it, and the
 * bark's. The noise that wanders the zones' edges is held at its mean, so each height is one plain place.
 */
import * as THREE from 'three/webgpu'
import { attribute, float, vec3 } from 'three/tsl'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { mireWetland } from '../../shared/previewParams'
import { LEVELS, levelNumber, qualityLevel, qualityProfile } from '../../src/core/quality'
import { seaLevel } from '../../src/world/seaLevel'
import { groundTones, runColour } from '../../src/world/terrain/barkGround'
import { ClipmapField, GroundReader, type GroundReading } from '../../src/world/terrain/clipmapField'
import { coniferMaterial, trunkFoot } from '../../src/world/terrain/conifers/coniferMaterial'
import { createTerrainMaterial, type TerrainMaterial } from '../../src/world/terrain/material'
import { lobeSurface } from '../../src/world/terrain/mireFlora/lobeSurface'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { LOOK_MIRE } from '../../src/world/terrain/palettes'
import { bloomSurface } from '../../src/world/terrain/starBloom/bloomSurface'
import { rootInGround, setFootGround } from '../../src/world/terrain/vegBlend'
import { pixelInputs } from '../lib/pixelInputs'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { runShader } from '../lib/shaderSum'

vi.mock('three/tsl', async (real) => {
  const tsl = await real<typeof import('three/tsl')>()
  return { ...tsl, mx_noise_float: () => tsl.float(0) }
})

const saved = params.snapshot('all')
const wear = (on: boolean) => params.set(mireWetland.def.id, on ? 1 : 0, 'preset')
const atlas = () => new THREE.DataTexture(new Uint8Array([90, 80, 128, 255]), 1, 1)

function planted(material: THREE.MeshStandardNodeMaterial, instanced: Record<string, number> = {}): THREE.InstancedMesh {
  const geometry = new THREE.CylinderGeometry(0.4, 0.5, 6, 6, 2).translate(0, 3, 0)
  const n = geometry.getAttribute('position').count
  for (const [name, size] of Object.entries({ color: 3, leaf: 1, tissue: 4, pigment: 4, glow: 4, night: 2, openPosition: 3, openNormal: 3, motion: 4, vein: 3, bloomLight: 3, seat: 3 }))
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(0.4), size))
  for (const [name, size] of Object.entries(instanced)) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(size), size))
  const mesh = new THREE.InstancedMesh(geometry, material, 1)
  mesh.setMatrixAt(0, new THREE.Matrix4())
  mesh.setColorAt(0, new THREE.Color(0.7, 0.8, 0.9))
  return mesh
}

describe("the Mire's trunks on its wetland shore (#919)", () => {
  let look: TerrainMaterial
  const reader = new GroundReader(), field = new ClipmapField()
  beforeAll(() => {
    look = createTerrainMaterial()
    look.setLook(LOOK_MIRE, false, false, 1e6, false, false, 0)
    reader.follow(field)
    setFootGround({ reader, look })
  })
  beforeEach(() => wear(true))
  afterAll(() => { setFootGround(null); reader.dispose(); look.dispose(); params.applySnapshot(saved) })

  /** The two colours at this height over the water, as the eye sees brightness. */
  function colours(height: number) {
    const at = () => vec3(12, seaLevel() + height, 34)
    const level = { height: float(0), normal: vec3(0, 1, 0), rock: float(0), cavity: float(0), canopy: float(0) } as unknown as GroundReading
    const { run } = groundTones(LOOK_MIRE, true)
    const eye = (rgb: number[]) => rgb.map((v) => Math.sqrt(Math.max(0, v)))
    return {
      ground: eye(runShader(() => look.footGround(at(), level, { shore: true, mire: true }))),
      bark: eye(runShader(() => runColour(run!, look.mireRun(at(), float(1))))),
    }
  }
  const apart = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])))

  it('gives bark the colour the ground is painted with, from the wet edge to the hills', () => {
    const shipped = groundTones(LOOK_MIRE).soil.toArray().map(Math.sqrt)
    const rows: string[] = []
    let stale = 0
    for (const height of [0, 0.2, 0.5, 0.8, 1.2, 1.9, 2.5, 3, 3.8, 4.6, 5.4, 6.5, 8, 10, 14, 20]) {
      const { ground, bark } = colours(height)
      rows.push(`${height} m: ground ${ground.map((v) => v.toFixed(2)).join(' ')}, bark ${bark.map((v) => v.toFixed(2)).join(' ')}, apart ${apart(ground, bark).toFixed(3)}`)
      stale = Math.max(stale, apart(ground, shipped))
    }
    console.info(rows.join('\n'))
    // The old soil's colour is far off, so this can tell.
    expect(stale).toBeGreaterThan(0.18)
    for (const height of [0, 0.2, 0.5, 0.8, 1.2, 1.9, 2.5, 3, 3.8, 4.6, 5.4, 6.5, 8, 10, 14, 20]) {
      const { ground, bark } = colours(height)
      expect(apart(ground, bark), rows.join('\n')).toBeLessThan(0.07)
    }
  })

  // Each with the fade between its shapes, as the game plants it: that takes an input too (#1015).
  const lodFade = 1
  const plants = {
    tree: { make: () => mireSurface(atlas(), true).material, instanced: { lodFade } },
    'star bloom': { make: () => bloomSurface(atlas(), true).material, instanced: { bloomPose: 4, lodFade } },
    'rain cup': { make: () => lobeSurface(atlas(), mireSurface(atlas(), true), look, true), instanced: { lodFade } },
  }
  it.each(Object.entries(plants))('%s: follows the shore as it is turned on and off, and back to the very same shader', (_name, plant) => {
    wear(false)
    const material = plant.make(), mesh = planted(material, plant.instanced)
    const seen = () => ({ ...buildStages(mesh, THREE.WGSLNodeBuilder), version: material.version, worn: (material as unknown as { mireShore: boolean }).mireShore })
    try {
      const off = seen()
      wear(true)
      const on = seen()
      // Three builds a material's shader again only for a new version and a new key, and an own property is in the key.
      expect(on.version).toBeGreaterThan(off.version)
      expect([off.worn, on.worn]).toEqual([false, true])
      expect(on.vertex).not.toBe(off.vertex)
      expect(shaderScopeErrors(on.vertex, on.fragment, 'wgsl')).toEqual([])
      wear(false)
      const back = seen()
      expect(back.version).toBeGreaterThan(on.version)
      expect(back.vertex).toBe(off.vertex)
      expect(back.fragment).toBe(off.fragment)
    } finally { mesh.geometry.dispose(); material.dispose() }
  })

  // Conifers stand on Alpine and may be asked for on any world; succulents are the Mire's own, in one plain material.
  const shared = {
    conifer: () => {
      const m = coniferMaterial(atlas(), { fade: true })
      rootInGround(m, { layers: { alpine: true, badlands: true, shore: true }, wood: attribute<'float'>('leaf', 'float').oneMinus(), trunk: trunkFoot })
      return m
    },
    succulent: () => {
      const m = new THREE.MeshStandardNodeMaterial()
      rootInGround(m, { layers: { shore: true }, reach: 0.3 })
      return m
    },
  }
  const worlds = { Archipelago: 0, Fire: 1, Alpine: 2, Tropic: 3, Glacial: 4, Mars: 9 }
  it.each(Object.entries(shared))('%s: has the shore in its shader on the Mire alone, and only while it is on', (_name, make) => {
    const go = (world: number) => look.setLook(world, world === 1, false, world === 2 ? 50 : 1e6, false, world === 2, world === 2 ? 4 : 0)
    const material = make(), mesh = planted(material)
    const seen = () => ({ ...buildStages(mesh, THREE.WGSLNodeBuilder), version: material.version })
    try {
      wear(false)
      const plain = seen()
      wear(true)
      const shore = seen()
      expect(shore.vertex.length).toBeGreaterThan(plain.vertex.length)
      expect(shaderScopeErrors(shore.vertex, shore.fragment, 'wgsl')).toEqual([])
      let last = shore.version
      for (const [world, index] of Object.entries(worlds)) {
        go(index)
        const there = seen()
        // Compared as flags: a failure should name the world, not print two shaders.
        expect(there.vertex === plain.vertex && there.fragment === plain.fragment, `${world}, with the Mire's shore on`).toBe(true)
        expect(there.version, `drawn anew on ${world}`).toBeGreaterThan(last)
        go(LOOK_MIRE)
        const back = seen()
        expect(back.vertex === shore.vertex && back.fragment === shore.fragment, `the Mire after ${world}`).toBe(true)
        last = back.version
      }
      // Between two other worlds nothing is built anew for the shore's sake.
      go(worlds.Alpine)
      const alpine = seen().version
      go(worlds.Tropic)
      expect(seen().version).toBe(alpine)
    } finally { go(LOOK_MIRE); mesh.geometry.dispose(); material.dispose() }
  })

  for (const [name, plant] of Object.entries(plants)) for (const backend of ['webgpu', 'webgl2'] as const) for (const [device, profile] of [['phone', 1], ['desktop', 2]] as const) {
    it(`${name}: takes no input more on the shore, and fits with the fade, ${backend} on a ${device}`, () => {
      params.set(qualityProfile.def.id, profile)
      params.set(qualityLevel.def.id, levelNumber(LEVELS.findIndex((level) => level.name === 'High')))
      const count = (on: boolean) => {
        wear(on)
        const mesh = planted(plant.make(), plant.instanced)
        try { return pixelInputs(mesh, backend) } finally { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose() }
      }
      const off = count(false), on = count(true)
      console.info(`INPUTS ${name} ${backend} ${device}: ${off.used} off, ${on.used} on, of ${on.limit}`)
      expect(on.used, on.names.join(' ')).toBeLessThanOrEqual(Math.min(off.used, 15))
    })
  }

  it('leaves the shore out where there is no terrain, as in a lab', () => {
    setFootGround(null)
    const { material } = mireSurface(atlas(), true), mesh = planted(material)
    try { expect(shaderScopeErrors(...(Object.values(buildStages(mesh, THREE.WGSLNodeBuilder)) as [string, string]), 'wgsl')).toEqual([]) }
    finally { setFootGround({ reader, look }); mesh.geometry.dispose(); material.dispose() }
  })
})
