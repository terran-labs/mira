/**
 * With the post effects switched off by hand the scene is drawn with four samples a pixel instead of one, and a shader
 * that reads the frame's depth has to say so. The bug this catches: three used the text written for one sample again
 * for four, the GPU refused it, and lamp beams, lamp glare and sprites were gone until the effects came back (#1446).
 */
import * as THREE from 'three/webgpu'
import { vec4 } from 'three/tsl'
import { afterEach, expect, it } from 'vitest'
import { GatedViewportDepthTexture, sceneDrawnWithSamples } from '../../src/core/midPassCopy'

afterEach(() => sceneDrawnWithSamples(1))

it('gives a material that reads the depth its own shader text for many samples, and the old one back', () => {
  const depth = new GatedViewportDepthTexture(), reader = new THREE.MeshBasicNodeMaterial(), plain = new THREE.MeshBasicNodeMaterial()
  reader.colorNode = vec4(depth as unknown as THREE.Node<'float'>, 0, 0, 1)
  const canvas = {}, renderer = { getRenderTarget: () => null, getCanvasTarget: () => canvas }
  // As three does for each material it draws that reads the copy, a copy of a material included.
  const twin = reader.clone()
  for (const material of [reader, twin]) depth.updateReference({ renderer, material } as unknown as THREE.NodeFrame)
  const one = reader.customProgramCacheKey(), versions = () => [reader.version, twin.version, plain.version], start = versions()

  sceneDrawnWithSamples(0)
  expect(versions(), 'one sample is one sample, however it is said').toEqual(start)

  sceneDrawnWithSamples(4)
  // three asks a material for its key again only when its version has moved.
  expect(versions()).toEqual([start[0] + 1, start[1] + 1, start[2]])
  expect(reader.customProgramCacheKey()).not.toBe(one)
  sceneDrawnWithSamples(4)
  expect(versions(), 'nothing is written again while the samples stay').toEqual([start[0] + 1, start[1] + 1, start[2]])

  sceneDrawnWithSamples(1)
  expect(versions()).toEqual([start[0] + 2, start[1] + 2, start[2]])
  expect(reader.customProgramCacheKey()).toBe(one)
})
