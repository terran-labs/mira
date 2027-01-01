/**
 * The blend between a cave's mouth and its hill (#1842). On the green worlds the hill's lip and the cave's stone lay the same
 * bare floor, or the turf's end marks where the one mesh stops. No other world's ground changes, and no texture is read for it:
 * the cave's stone has no room for one.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { greenLook } from '../../src/world/terrain/caves/mouthGround'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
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

it('lays the same bare floor on both sides of the seam, on the green worlds alone and with no texture', () => {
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
            const body = /fn mouthStones[\s\S]*?\n}/.exec(fragment)?.[0]
            expect(Boolean(body), `bare soil on the ${name} of ${tag}`).toBe(lays)
            if (body) { green++; expect(body).not.toMatch(/texture/) }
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

it('leaves the light from below as it is on everything but the hill at a mouth and its stone', () => {
  const below = vec3(1, 1, 1), sky = vec3(0.5, 0.5, 0.5), own = new THREE.MeshStandardNodeMaterial()
  expect(groundLightFor(own, below, sky)).toBe(below)
  expect(groundLightFor(null, below, sky)).toBe(below)
  setHillSkyShare(own, float(1))
  expect(groundLightFor(own, below, sky)).not.toBe(below)
  own.dispose()
})
