/**
 * The glow of cave rock keeps its colour in a world with lava (#1028, #1383).
 *
 * A negative glow means two things: a cold spring's own light, and in a world with lava the light a magma pool throws on
 * its chamber. Two branches brought them in without a conflict, and together they lit the magma chamber turquoise.
 */
import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { createCaveRock, springLight } from '../../src/world/terrain/caves/rockMaterial'
import { createTerrainMaterial } from '../../src/world/terrain/material'

/** Whether the cave rock's compiled fragment shader reads the cold spring's colour. */
function readsSpringColour(lava: boolean): boolean {
  const ground = createTerrainMaterial()
  const look = new Proxy(ground, { get: (t, k) => k === 'activeGroundBiomes' ? { alpine: false, snow: false, lava, turf: false } : Reflect.get(t, k, t) })
  const rock = createCaveRock(look), plane = new THREE.PlaneGeometry(), corners = plane.attributes.position.count
  plane.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(corners * 4), 4))
  for (const name of ['caveFill', 'caveMouth']) plane.setAttribute(name, new THREE.BufferAttribute(new Float32Array(corners), 1))
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined, hasFeature: () => false, hasCompatibility: () => false })
  Object.assign(renderer.backend, { renderer })
  const mesh = new THREE.Mesh(plane, rock.material), scene = new THREE.Scene(), sky = new THREE.HemisphereLight()
  scene.add(sky, mesh)
  const builder = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene; camera: THREE.Camera; lightsNode: unknown; uniforms: { fragment: { node: unknown }[] }; build(): void
  }
  Object.assign(builder, { scene, camera: new THREE.PerspectiveCamera(), lightsNode: new THREE.LightsNode().setLights([sky]) })
  builder.build()
  rock.dispose(); ground.dispose(); plane.dispose()
  return builder.uniforms.fragment.some(u => u.node === springLight)
}

it('gives cave rock the cold spring\'s colour only in a world without lava', () => {
  expect(readsSpringColour(false)).toBe(true)
  expect(readsSpringColour(true)).toBe(false)
}, 60000)
