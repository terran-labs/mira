import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import type { VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applyShowroom, paintCanopy, setRole, showroomSkyVisibility } from '../../src/vehicles/skins/showroom'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { setSkyAccessGrids } from '../../src/world/terrain/caves/skyAccessNodes'
import { CAVE_SUN_FULL, CAVE_SUN_GONE } from '../../src/world/terrain/caves/skyAccessParams'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const backends = [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const

it('cuts reflected sky off with the sun on cave rock even without a directional light (#1456)', () => {
  const ground = createTerrainMaterial(), rock = createCaveRock(ground)
  const plane = new T.PlaneGeometry(), env = new T.CubeTexture()
  const mesh = new T.Mesh(plane, rock.material)
  rock.material.envMap = env
  for (const [name, size] of [['cavernData', 4], ['caveFill', 1], ['caveMouth', 1]] as const) {
    plane.setAttribute(name, new T.BufferAttribute(new Float32Array(4 * size), size))
  }
  try {
    for (const [lang, Builder] of backends) {
      const { vertex, fragment } = buildStages(mesh, Builder)
      expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
      expect(fragment.replace(/\s/g, '')).toContain(`smoothstep(${CAVE_SUN_GONE},${CAVE_SUN_FULL},`)
    }
  } finally {
    rock.dispose(); ground.dispose(); plane.dispose(); env.dispose()
  }
})

function vehicle() {
  const owner = new T.Group(), root = new T.Group()
  owner.add(root)
  let detail: VehicleDetail = () => {}
  owner.userData.registerVehicleDetail = (fn: VehicleDetail) => { detail = fn; return () => {} }
  const parts = (['paint', 'glass'] as const).map(role =>
    new T.Mesh(new T.BoxGeometry(), setRole(new T.MeshStandardMaterial(), role)))
  root.add(...parts)
  const release = applyShowroom(root, Object.assign(() => {}, { decorationId: 'sky-access' }))
  return {
    parts,
    move(x: number) { owner.position.x = x; detail(2, false, 3) },
    dispose() {
      release()
      for (const part of parts) { part.geometry.dispose(); part.material.dispose() }
    },
  }
}

it('updates paint, glass and coat as one car crosses a mouth while another shares its materials (#1456)', () => {
  const tier = vehicleShading.value, canopy = paintCanopy.value
  params.set(vehicleShading.def.id, 2)
  params.set(paintCanopy.def.id, false)
  const a = vehicle(), b = vehicle(), env = new T.CubeTexture()
  const visibility = (object: T.Mesh) => {
    showroomSkyVisibility.update({ object })
    return showroomSkyVisibility.value
  }
  try {
    setSkyAccessGrids([{
      x: 0, z: 0, dirX: 1, dirZ: 0, s0: 0, t0: 0, baseY: 0, ns: 2, nt: 2,
      centreX: 0.5, centreZ: 0.5, radius: 2,
      d: new Float32Array([0, 80, 0, 80]), roof: new Float32Array(4).fill(12),
    }], 2048)
    a.move(1); b.move(10)
    for (const [i, part] of a.parts.entries()) {
      expect(part.material).toBe(b.parts[i].material)
      expect(visibility(part)).toBe(0)
      expect(visibility(b.parts[i])).toBe(1)
      expect(visibility(part)).toBe(0)
      part.material.envMap = env
      for (const [lang, Builder] of backends) {
        const { vertex, fragment } = buildStages(part, Builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        // The cave takes what the part mirrors of the sky. The hemisphere light is in the same sums and stays, or metal goes black (#1551).
        for (const sum of ['radiance', 'clearcoatRadiance']) {
          const share = new RegExp(`\\b${sum} = \\( ${sum} \\+ \\( nodeVar\\d+ \\* vec3(?:<f32>)?\\( ([\\w.]+) \\) \\) \\)`).exec(fragment)?.[1]
          expect(share, `${lang} ${sum}`).toBeDefined()
          const scaled = fragment.split('\n').filter(line => line.includes(`${sum} = ( ${sum} * `) && line.includes(share!))
          expect(scaled).toEqual([])
        }
      }
    }
    a.move(0.25)
    expect(visibility(a.parts[0])).toBeGreaterThan(0)
    expect(visibility(a.parts[0])).toBeLessThan(1)
    a.move(0)
    expect(visibility(a.parts[1])).toBe(1)
  } finally {
    a.dispose(); b.dispose(); env.dispose()
    setSkyAccessGrids([], 0)
    params.set(vehicleShading.def.id, tier)
    params.set(paintCanopy.def.id, canopy)
  }
})
