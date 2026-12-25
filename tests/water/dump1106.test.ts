// MEASUREMENT ONLY (#1106). This never merges and guards against no player bug: it is not a test.
// It writes the fragment shader of lit materials on a world with water, once whole and once with
// each piece of the underwater block left out, so the pieces can be read and counted without a
// phone or a browser. Files go to $NEXUS_OUT (or the temporary folder): table.txt and *.wgsl.
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater, setStripForMeasure } from '../../src/world/water/underwater'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'

/** The fragment shader of `mesh` under the game's fog, as tests/water/lean-fog-tiers.test.ts builds it. */
function fragmentOf(mesh: THREE.Mesh, f16: boolean, liquid: 'water' | null): string {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  const terrain = {
    size: 2048,
    heightAt: () => -20,
    liquidKindAt: () => liquid,
    liquidHeightAt: () => (liquid ? 0 : -1000),
  } as unknown as Terrain
  const banks = createFogBanks(terrain)
  const fogColor = uniform(new THREE.Color(0x6ea0cc))
  const sunDir = new THREE.Vector3(0.4, 0.6, 0.5).normalize()
  const sunCol = new THREE.Color(1, 0.96, 0.9)
  const haze = heightFog(fogColor, uniform(0.0002), {
    direction: () => sunDir,
    color: () => sunCol,
    sky: () => sky.color,
    fxColor: fogColor,
  }, banks.input)
  scene.fogNode = weatherFog(haze)
  const underwater = new Underwater({ scene, camera } as unknown as Game, terrain)
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      fogNode: unknown
      build(): void
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.fogNode = scene.fogNode
    b.build()
    return b.fragmentShader
  } finally {
    scene.remove(mesh)
    underwater.dispose()
    banks.dispose()
  }
}

const count = (text: string, re: RegExp): number => (text.match(re) ?? []).length

it('writes the lit fragment shaders with each underwater piece left out (#1106 measurement)', () => {
  const out = process.env.NEXUS_OUT || join(tmpdir(), 'dump1106')
  mkdirSync(out, { recursive: true })
  const before = qualityProfile.value
  params.set(qualityProfile.def.id, 1) // the phone's profile
  // The registry's own defaults describe a lava world. Here: a water sea with no lava anywhere,
  // against a world with no liquid at all, as Tropic or Alpine against a dry planet.
  const worldIds = ['terrain.dry', 'world.seaKind', 'terrain.kind'] as const
  const worldBefore = worldIds.map(id => params.get(id)!.value)
  const setWorld = (dry: boolean): void => {
    params.set('terrain.dry', dry ? 1 : 0)
    params.set('world.seaKind', 1)
    params.set('terrain.kind', 1)
  }
  const geo = new THREE.BoxGeometry(1, 1, 1)
  const standard = new THREE.MeshStandardNodeMaterial({ color: 0x336699, roughness: 0.7 })
  const vehicle = new THREE.MeshPhysicalNodeMaterial({ color: 0x336699, roughness: 0.4, clearcoat: 1 })
  vehicle.userData.leanFog = 'vehicle'
  const stone = new THREE.MeshStandardNodeMaterial({ color: 0x777777, roughness: 0.9 })
  stone.userData.leanFog = 'underwater'
  const terrainLook = createTerrainMaterial()
  const failures: string[] = []
  try { terrainLook.setLook(0, false, false, 1e6) } catch (error) { failures.push(`terrain setLook: ${String(error).slice(0, 200)}`) }
  const materials: Array<[string, THREE.Material]> = [
    ['standard', standard],
    ['vehicle', vehicle],
    ['stone', stone],
    ['terrain', terrainLook.material as THREE.Material],
  ]
  // 'none' is the shader as shipped; 'dry' is the same material on a world with no water at all.
  const pieces = ['none', 'dry', 'water', 'litlean', 'bed', 'column', 'ray', 'mask', 'cockpit', 'shafts']
  const lines = ['material tier piece | chars | chars in main | var in main | let in main | if in main | functions | saved against none']
  try {
    for (const [name, material] of materials) {
      for (const f16 of [true, false]) {
        const tier = f16 ? 'f16' : 'f32'
        let whole = 0
        for (const piece of pieces) {
          setStripForMeasure(piece === 'none' || piece === 'dry' ? [] : [piece])
          let text: string
          setWorld(piece === 'dry')
          try {
            text = fragmentOf(new THREE.Mesh(geo, material), f16, piece === 'dry' ? null : 'water')
          } catch (error) {
            failures.push(`${name} ${tier} ${piece}: ${String((error as Error)?.message ?? error).slice(0, 300)}`)
            continue
          }
          const at = text.lastIndexOf('fn main')
          const main = at >= 0 ? text.slice(at) : text
          if (piece === 'none') whole = text.length
          lines.push([
            `${name} ${tier} ${piece}`,
            text.length,
            main.length,
            count(main, /\bvar\b/g),
            count(main, /\blet\b/g),
            count(main, /\bif\s*\(/g),
            count(text, /\bfn\s+\w+/g),
            whole ? whole - text.length : '',
          ].join(' | '))
          // Every piece for the plain lit material on the phone's tier; the ends of the range for the rest.
          if ((name === 'standard' && f16) || piece === 'none' || piece === 'dry' || piece === 'water') {
            writeFileSync(join(out, `${name}-${tier}-${piece}.wgsl`), text)
          }
        }
      }
    }
  } finally {
    setStripForMeasure([])
    params.set(qualityProfile.def.id, before)
    worldIds.forEach((id, i) => params.set(id, worldBefore[i]))
    geo.dispose()
    for (const [, material] of materials) material.dispose()
  }
  writeFileSync(join(out, 'table.txt'), [...lines, '', 'failures:', ...failures, ''].join('\n'))
  expect(lines.length).toBeGreaterThan(1)
})
