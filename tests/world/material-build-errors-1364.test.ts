/**
 * three.js logs an error and leaves a line out when a shader sets a value outside a shader function. The shader still
 * compiles and draws, so the line's effect is missing and nobody sees it: a cave's lip never gave up its bounced light,
 * for a day of accepted pictures (#1364). Every world's ground and cave stone must build without any such error.
 */
import { afterAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { caveRockGeometry, createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { buildStages } from '../lib/shaderScope'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

it('builds the ground and the cave stone of every world without a logged shader error, on computers and phones', () => {
  const logged = new Set<string>()
  let building = ''
  const spy = vi.spyOn(console, 'error').mockImplementation((first: unknown) => { logged.add(`${building}: ${String(first)}`) })
  const three = new Float32Array(3)
  const stone = caveRockGeometry('stone', { positions: new Float32Array(9), normals: new Float32Array(9), volcanic: three, skin: three, light: three, glow: three, indices: new Uint32Array([0, 1, 2]) })
  const hill = new THREE.PlaneGeometry(), corners = hill.getAttribute('position').count
  for (const name of ['volcanic', 'road']) hill.setAttribute(name, new THREE.BufferAttribute(new Float32Array(corners), 1))
  // The clipmap's rings and the cave mouths' pieces of the hill carry it, and the lip's share comes from it.
  hill.setAttribute('insetFrame', new THREE.BufferAttribute(new Float32Array(corners * 4), 4))
  let built = 0
  try {
    for (const [kind, profile, level] of [['computer', 2, 3], ['phone', 1, 2]] as [string, number, QualityLevel][]) {
      params.set(qualityProfile.def.id, profile)
      params.set(qualityLevel.def.id, level)
      for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
      for (const planet of PLANETS) {
        building = `${planet.id} on a ${kind}`
        const { look, alpineRelief } = settingsForRecipe(planet), hot = look === 0
        // Rings and cave mouths draw with the first, distant and collider chunks with the second.
        for (const ground of [createTerrainMaterial(new ClipmapField().nodes()), createTerrainMaterial()]) {
          ground.setLook(look, hot, hot, look === 2 || look === 4 ? 50 : 1e6, false, look === 2, alpineRelief)
          const rock = createCaveRock(ground), arch = createCaveRock(ground, { isArch: true })
          for (const mesh of [new THREE.Mesh(hill, ground.material), new THREE.Mesh(stone, rock.material), new THREE.Mesh(stone, arch.material)]) {
            expect(buildStages(mesh, THREE.WGSLNodeBuilder).fragment).toContain('fn main')
            built++
          }
          arch.dispose(); rock.dispose(); ground.dispose()
        }
      }
    }
  } finally {
    spy.mockRestore(); hill.dispose(); stone.dispose()
  }
  expect(built).toBe(2 * PLANETS.length * 2 * 3)
  expect([...logged]).toEqual([])
}, 60_000)
