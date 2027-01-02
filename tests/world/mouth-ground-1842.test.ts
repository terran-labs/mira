/**
 * The blend between a cave's mouth and its hill (#1842). On the green worlds the hill's lip and the cave's stone lay the same
 * earth, or the turf's end marks where the one mesh stops, and no other world's ground changes. What a mouth tells the paint
 * rides in the length of its normals, and has to come back out of a float as it went in.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { type CavernPlacement, centreline } from '../../src/world/terrain/caves/cavernShape'
import { greenLook, thrownIn } from '../../src/world/terrain/caves/mouthGround'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { mouthMark, setMark, wayAt } from '../../src/world/terrain/caves/mouthMarks'
import { groundLightFor, setHillSkyShare } from '../../src/world/terrain/caves/skyAccessNodes'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { float, vec3 } from 'three/tsl'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const before = new Map([...Object.keys(presetFor(4)), qualityProfile.def.id, qualityLevel.def.id].map(id => [id, params.get(id)?.value]))
const as = (profile: number, level: QualityLevel) => {
  params.set(qualityProfile.def.id, profile); params.set(qualityLevel.def.id, level)
  for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
}

const derivativesInBranches = (fragment: string): string[] => {
  const found: string[] = []
  let depth = 0
  for (const line of fragment.slice(fragment.indexOf('fn main(')).split('\n')) {
    if (depth > 1 && /\b(dpdx|dpdy|fwidth)\w*\(/.test(line)) found.push(line.trim())
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length
  }
  return found
}

it('lays the same earth on both sides of the seam, on the green worlds alone', () => {
  const three = new Float32Array(3)
  const stone = caveRockGeometry('stone', { positions: new Float32Array(9), normals: new Float32Array(9), volcanic: three, skin: three, light: three, glow: three, indices: new Uint32Array([0, 1, 2]) })
  const hill = new THREE.PlaneGeometry(), corners = hill.getAttribute('position').count
  for (const name of ['volcanic', 'road']) hill.setAttribute(name, new THREE.BufferAttribute(new Float32Array(corners), 1))
  hill.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array(corners * 4), 4))
  let green = 0
  try {
    for (const [profile, level] of [[2, 4], [1, 2]] as const) {
      as(profile, level)
      for (const planet of PLANETS) {
        const { look, alpineRelief } = settingsForRecipe(planet), hot = look === 0, tag = `${planet.id} ${profile === 2 ? 'computer' : 'phone'}`
        const ground = createTerrainMaterial(new ClipmapField().nodes())
        ground.setLook(look, hot, hot, look === 2 || look === 4 ? 50 : 1e6, false, look === 2, alpineRelief)
        const rock = createCaveRock(ground), arch = createCaveRock(ground, { isArch: true })
        try {
          for (const [name, geometry, material, lays] of [['hill', hill, ground.material, greenLook(look)], ['stone', stone, rock.material, greenLook(look)], ['arch', stone, arch.material, false]] as const) {
            const { vertex, fragment } = buildStages(new THREE.Mesh(geometry, material), THREE.WGSLNodeBuilder)
            expect(shaderScopeErrors(vertex, fragment, 'wgsl'), `${tag} ${name}`).toEqual([])
            // WebGPU refuses a shader that takes a derivative in a branch, and `select` is one. Mars and Glacial do, where a uniform decides.
            if (name === 'hill' && planet.id !== 'ares' && planet.id !== 'ice') expect(derivativesInBranches(fragment), `${tag} ${name}`).toEqual([])
            const earth = /\bmouthEarth\b/.test(fragment)
            expect(earth, `earth on the ${name} of ${tag}`).toBe(lays)
            if (earth) green++
          }
        } finally { arch.dispose(); rock.dispose(); ground.dispose() }
      }
    }
    expect(green).toBe(PLANETS.filter(p => greenLook(settingsForRecipe(p).look)).length * 4)
    expect(green).toBeGreaterThan(0)
  } finally {
    for (const [id, v] of before) if (v !== undefined) params.set(id, v)
  }
}, 240_000)

it('throws the light of earth and stone into the caves of the green worlds, and of the open land into all others', () => {
  const to = new THREE.Vector3(), turf = [0.225, 0.44, 0.082] as const
  for (const planet of PLANETS) {
    const { look } = settingsForRecipe(planet)
    thrownIn(look, turf, to)
    if (!greenLook(look)) expect(to.toArray(), planet.id).toEqual([...turf])
    else expect(Math.max(to.x, to.y, to.z) / Math.min(to.x, to.y, to.z), planet.id).toBeLessThan(2)
  }
})

it('reads a mark back out of a normal of any direction', () => {
  for (let i = 0; i < 4000; i++) {
    const a = i * 2.399, y = 1 - 2 * ((i + 0.5) / 4000), r = Math.sqrt(1 - y * y), frame = new Float32Array([r * Math.cos(a), y, r * Math.sin(a), -37])
    const mark = mouthMark(-2.5 + (i % 90) / 10, (i % 31) / 30, y)
    setMark(frame, 0, mark)
    const long = Math.fround(Math.hypot(frame[0], frame[1], frame[2]))
    // A phone's square root may be a few steps of a float off.
    for (const off of [-8, 0, 8]) expect(Math.floor((long * (1 + off * 2 ** -24) - 1) * 32768 + 0.5)).toBe(mark)
    expect(frame[3]).toBe(-37)
  }
})

it('knows the way in of a cave with one mouth as of one with two', () => {
  // With no far end its distance was infinity less infinity: every such mouth on the green worlds drew broken normals.
  const cave = { tunnelHalf: 5, length: 60, bend: 0 } as unknown as CavernPlacement
  for (const back of [Infinity, 60]) {
    const way = { front: 2, back, out: 4, outBack: 5 }
    expect(wayAt(cave, way, 30, centreline(cave, 30)), `far end at ${back}`).toBe(1)
    for (let s = -10; s <= 75; s++) for (const t of [-20, -3, 0, 4]) {
      const near = wayAt(cave, way, s, t)
      expect(near >= 0 && near <= 1, `${near} at ${s}, ${t}, far end at ${back}`).toBe(true)
    }
  }
})

it('leaves the light from below as it is on everything but the hill at a mouth and its stone', () => {
  const below = vec3(1, 1, 1), sky = vec3(0.5, 0.5, 0.5), own = new THREE.MeshStandardNodeMaterial()
  expect(groundLightFor(own, below, sky)).toBe(below)
  expect(groundLightFor(null, below, sky)).toBe(below)
  setHillSkyShare(own, float(1))
  expect(groundLightFor(own, below, sky)).not.toBe(below)
  own.dispose()
})
