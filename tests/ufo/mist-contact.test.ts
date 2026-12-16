import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { disposeMistMaterial, HullMist } from '../../src/world/ufo/craft/mist'
import type { HullEnvelope } from '../../src/world/ufo/craft/types'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const envelope: HullEnvelope = {
  sections: [{ y: 0, rx: 0, rz: 0 }, { y: 6, rx: 10, rz: 8 }, { y: 12, rx: 1, rz: 1 }],
  bottomY: 0,
  topY: 12,
  crest: [[0, 12, 0]],
  boundingRadius: 13,
}

describe('UFO hull mist opaque contact', () => {
  afterEach(disposeMistMaterial)

  it.each([
    ['wgsl', THREE.WGSLNodeBuilder, /\btextureLoad\(/],
    ['glsl', THREE.GLSLNodeBuilder, /\btexelFetch\(/],
  ] as const)('builds a %s depth-reading fragment only with a depth source', (lang, Builder, depthRead) => {
    const depth = new THREE.DepthTexture(8, 8)
    const plain = new HullMist(envelope)
    const soft = new HullMist(envelope, 1, depth)
    try {
      const bareStages = buildStages(plain.mesh, Builder)
      const softStages = buildStages(soft.mesh, Builder)
      expect(bareStages.fragment).not.toMatch(depthRead)
      expect(softStages.fragment).toMatch(depthRead)
      expect(shaderScopeErrors(softStages.vertex, softStages.fragment, lang)).toEqual([])
      expect(soft.mesh.material.depthTest).toBe(true)
      expect(soft.mesh.material.depthWrite).toBe(false)
    } finally {
      soft.dispose()
      plain.dispose()
      depth.dispose()
    }
  })

  it('leaves the view depth texture alive when a craft is replaced', () => {
    const depth = new THREE.DepthTexture(8, 8)
    const mist = new HullMist(envelope, 1, depth)
    let textureDisposed = false
    let materialDisposed = false
    depth.addEventListener('dispose', () => { textureDisposed = true })
    mist.mesh.material.addEventListener('dispose', () => { materialDisposed = true })
    try {
      mist.dispose()
      expect(materialDisposed).toBe(true)
      expect(textureDisposed).toBe(false)
    } finally {
      depth.dispose()
    }
  })
})
