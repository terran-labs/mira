import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { GroundPools } from '../../src/vehicles/effects/pools'
import { LAMP_POSES } from '../../src/vehicles/effects/lamps'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { dustSprite, tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { SparkBatch } from '../../src/weapons/impact/SparkBatch'

const SRC_ROOT = resolve(import.meta.dirname, '../../src')

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectTsFiles(full))
    else if (entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}

/** The buffer that uploads an attribute: its own, or the interleaved buffer it shares. */
const upload = (a: T.BufferAttribute | T.InterleavedBufferAttribute) => a instanceof T.InterleavedBufferAttribute ? a.data : a

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

describe('GPU buffer usage and ranged dynamic updates', () => {
  it('avoids DynamicDrawUsage in src so WebGPURenderer does not upload every pass unconditionally', () => {
    const offenders: string[] = []
    for (const file of collectTsFiles(SRC_ROOT)) {
      const code = stripComments(readFileSync(file, 'utf8'))
      if (/\bDynamicDrawUsage\b/.test(code)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('uses StreamDrawUsage on dynamic effect and spark batches', () => {
    const marks = new RibbonBatch(4, tyreMarkAlpha)
    const trails = new RibbonBatch(4, undefined, true, 1, { facing: true, keepLive: true })
    const pools = new GroundPools(2)
    const particles = new ParticleBatch(4, dustSprite)
    const sparks = new SparkBatch(4, 'test-sparks')

    try {
      for (const batch of [marks, trails]) {
        for (const [name, attr] of Object.entries(batch.mesh.geometry.attributes) as [string, T.BufferAttribute][]) {
          if (name === 'uv') continue
          expect(upload(attr).usage).toBe(T.StreamDrawUsage)
        }
      }
      for (const attr of Object.values(pools.mesh.geometry.attributes) as T.BufferAttribute[]) {
        expect(upload(attr).usage).toBe(T.StreamDrawUsage)
      }
      expect(pools.mesh.geometry.index?.usage).toBe(T.StreamDrawUsage)

      for (const name of ['fxOrigin', 'fxVelocity', 'fxSettings', 'fxTint']) {
        expect(upload(particles.mesh.geometry.getAttribute(name) as T.BufferAttribute).usage).toBe(T.StreamDrawUsage)
      }
      for (const name of ['sparkOrigin', 'sparkVelocity', 'sparkSettings', 'sparkPlane', 'sparkMotion', 'sparkTint']) {
        expect((sparks.mesh.geometry.getAttribute(name) as T.BufferAttribute).usage).toBe(T.StreamDrawUsage)
      }
    } finally {
      marks.dispose()
      trails.dispose()
      pools.dispose()
      particles.dispose()
      sparks.dispose()
    }
  })

  it('skips repeated GPU uploads when GroundPools stays empty', () => {
    const pools = new GroundPools(2)
    const camera = new T.Vector3(0, 5, 10)
    const heightAt = () => 0
    const tintAt = (_x: number, _z: number, out: { r: number; g: number; b: number }) => { out.r = out.g = out.b = 0.5 }
    const pos = upload(pools.mesh.geometry.getAttribute('position') as T.InterleavedBufferAttribute)
    const idx = pools.mesh.geometry.index as T.BufferAttribute

    try {
      const initPosV = pos.version
      const initIdxV = idx.version
      pools.update([], camera, heightAt, tintAt)
      expect(pos.version).toBe(initPosV)
      expect(idx.version).toBe(initIdxV)

      const obj = new T.Object3D()
      pools.update([{ object: obj, pose: LAMP_POSES.buggy, size: 1, strength: 1 }], camera, heightAt, tintAt)
      expect(pools.drawn).toBe(1)
      expect(pos.version).toBeGreaterThan(initPosV)

      const afterActivePosV = pos.version
      const afterActiveIdxV = idx.version
      pools.update([], camera, heightAt, tintAt)
      expect(pools.drawn).toBe(0)
      expect(pos.version).toBe(afterActivePosV + 1)
      expect(idx.version).toBe(afterActiveIdxV + 1)

      const afterClearPosV = pos.version
      const afterClearIdxV = idx.version
      pools.update([], camera, heightAt, tintAt)
      expect(pos.version).toBe(afterClearPosV)
      expect(idx.version).toBe(afterClearIdxV)
    } finally {
      pools.dispose()
    }
  })

  it('clears pending ranges without uploading dead vertices when RibbonBatch expires empty', () => {
    const ribbon = new RibbonBatch(4, undefined, true, 1, { facing: true, keepLive: true })
    const pos = upload(ribbon.mesh.geometry.getAttribute('position') as T.InterleavedBufferAttribute)
    const side = upload(ribbon.mesh.geometry.getAttribute('fxSide') as T.InterleavedBufferAttribute)
    const color = new T.Color(1, 1, 1)

    try {
      ribbon.trail(new T.Vector3(0, 0, 0), 0, 1, new T.Vector3(0, 0, 1), 1, 0.2, 0.5, color)
      ribbon.trail(new T.Vector3(0, 0, 1), 0, 1, new T.Vector3(0, 0, 2), 1, 0.2, 2.0, color)

      ribbon.clock.value = 1.0
      const beforePartial = pos.version
      ribbon.expire()
      expect(ribbon.used).toBe(1)
      expect(pos.version).toBe(beforePartial + 1)

      ribbon.clock.value = 3.0
      const beforeEmpty = pos.version
      ribbon.expire()
      expect(ribbon.used).toBe(0)
      expect(pos.version).toBe(beforeEmpty)
      expect(pos.updateRanges).toEqual([])
      expect(side.updateRanges).toEqual([])
    } finally {
      ribbon.dispose()
    }
  })
})
