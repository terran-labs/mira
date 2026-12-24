/**
 * #783: keep Blender-exported Omega anchors (`src/vehicles/omega/meshes/anchors.json`) locked
 * to `Omega.ts` `noseLocal` and `towHitchLocal` across every build so a future Blender re-export
 * can never silently drift grapple or tow anchors.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'

interface AnchorManifest {
  builds: Record<string, {
    noseLocal: [number, number, number]
    towHitchLocal: [number, number, number]
  }>
}

const anchorsPath = resolve(import.meta.dirname, '../../src/vehicles/omega/meshes/anchors.json')
const manifest: AnchorManifest = JSON.parse(readFileSync(anchorsPath, 'utf8'))

const BUILD_KEYS: Record<number, string> = {
  0: 'standard',
  1: 'behemoth',
  2: 'tracks',
  3: 'leviathan',
}

describe('Omega exported anchors.json sync (#783)', () => {
  it.each(OMEGA_BUILDS)('$name: noseLocal and towHitchLocal match anchors.json', (build) => {
    const key = BUILD_KEYS[build.id]
    expect(key, `missing anchor key for build id ${build.id}`).toBeDefined()
    const exported = manifest.builds[key]
    expect(exported, `anchors.json missing build "${key}"`).toBeDefined()

    const rear = OMEGA.length / 2 + (build.is6x6 ? OMEGA.stretch : 0)
    const nose = Omega.prototype.noseLocal.call({ craft: { rear } }, new THREE.Vector3())
    const hitch = Omega.prototype.towHitchLocal.call({ craft: { rear } }, new THREE.Vector3())

    for (let i = 0; i < 3; i++) {
      expect(exported.noseLocal[i], `${key}.noseLocal[${i}]`).toBeCloseTo(nose.getComponent(i), 4)
      expect(exported.towHitchLocal[i], `${key}.towHitchLocal[${i}]`).toBeCloseTo(hitch.getComponent(i), 4)
    }
  })
})
