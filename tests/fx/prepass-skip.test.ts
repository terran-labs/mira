import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { getPrePassSkip, registerPrePassSkip } from '../../src/core/prePassSkip'

describe('prePassSkip registry', () => {
  it('registers, isolates per scene, and unregisters objects cleanly', () => {
    const sceneA = new THREE.Scene()
    const sceneB = new THREE.Scene()
    const grass = new THREE.Group()
    const kelp = new THREE.Group()

    expect(getPrePassSkip(sceneA)).toBeUndefined()
    const unGrass = registerPrePassSkip(sceneA, grass)
    const unKelp = registerPrePassSkip(sceneA, kelp)

    expect(getPrePassSkip(sceneA)?.has(grass)).toBe(true)
    expect(getPrePassSkip(sceneA)?.has(kelp)).toBe(true)
    expect(getPrePassSkip(sceneB)).toBeUndefined()

    unGrass()
    expect(getPrePassSkip(sceneA)?.has(grass)).toBe(false)
    expect(getPrePassSkip(sceneA)?.has(kelp)).toBe(true)

    unKelp()
    expect(getPrePassSkip(sceneA)?.size).toBe(0)
  })
})
