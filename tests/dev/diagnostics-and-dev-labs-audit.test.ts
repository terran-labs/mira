import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PointLight, Vector3 } from 'three/webgpu'
import { cloneStressCopy, floorOpacity, RollingAverage, stressGrid } from '../../src/dev/vehicleLab/logic'
import { decimals } from '../../src/dev/vehicleLab/ui'
import { heightBar } from '../../src/dev/theLab/ufoStudiesViews'
import { spaceBaseOrbitFrame } from '../../src/dev/theLab/spaceBasesCamera'

const ROOT = resolve(__dirname, '../..')

describe('diagnostics and dev labs edge-case and disposal audit', () => {
  describe('vehicleLab logic and ui numeric guards', () => {
    it('RollingAverage ignores non-finite values and clamps non-positive capacities', () => {
      const avg = new RollingAverage(3)
      avg.push(10)
      avg.push(Number.NaN)
      avg.push(Number.POSITIVE_INFINITY)
      avg.push(Number.NEGATIVE_INFINITY)
      avg.push(20)
      expect(avg.average).toBe(15)

      const zeroCap = new RollingAverage(0)
      zeroCap.push(42)
      expect(zeroCap.average).toBe(42)

      const nanCap = new RollingAverage(Number.NaN)
      nanCap.push(8)
      expect(nanCap.average).toBe(8)
    })

    it('floorOpacity returns finite fallback for non-finite heights', () => {
      expect(floorOpacity(Number.NaN)).toBe(1)
      expect(floorOpacity(Number.POSITIVE_INFINITY)).toBe(1)
      expect(floorOpacity(Number.NEGATIVE_INFINITY)).toBe(1)
      expect(floorOpacity(0)).toBe(0)
      expect(floorOpacity(2)).toBe(1)
    })

    it('stressGrid returns empty slots for zero, negative, or non-finite counts', () => {
      expect(stressGrid(0, 4, 4)).toEqual([])
      expect(stressGrid(-5, 4, 4)).toEqual([])
      expect(stressGrid(Number.NaN, 4, 4)).toEqual([])
      expect(stressGrid(Number.POSITIVE_INFINITY, 4, 4)).toEqual([])
      expect(stressGrid(4, 4, 4)).toHaveLength(4)
    })

    it('decimals returns finite precision for zero, negative, or non-finite steps', () => {
      expect(decimals(0)).toBe(2)
      expect(decimals(-0.5)).toBe(2)
      expect(decimals(Number.NaN)).toBe(2)
      expect(decimals(Number.POSITIVE_INFINITY)).toBe(2)
      expect(decimals(1)).toBe(0)
      expect(decimals(0.05)).toBe(2)
    })

    it('cloneStressCopy clones Mesh subclasses with required constructor args and omits lights', () => {
      class CustomBatchMesh extends Mesh {
        constructor(geom: BoxGeometry, mat: MeshBasicMaterial) {
          if (!geom) throw new TypeError('template geometry required')
          super(geom, mat)
        }
      }
      const root = new Group()
      const geom = new BoxGeometry(1, 1, 1)
      const mat = new MeshBasicMaterial()
      const custom = new CustomBatchMesh(geom, mat)
      custom.position.set(1, 2, 3)
      const cyclic: Record<string, unknown> = {}
      cyclic.self = cyclic
      custom.userData = { cyclic }
      const light = new PointLight(0xffffff, 1)
      root.add(custom, light)

      const cloned = cloneStressCopy(root)
      expect(cloned).not.toBeNull()
      expect(cloned!.children).toHaveLength(1)
      const child = cloned!.children[0] as Mesh
      expect(child).toBeInstanceOf(Mesh)
      expect(child.geometry).toBe(geom)
      expect(child.material).toBe(mat)
      expect(child.position.toArray()).toEqual([1, 2, 3])
      geom.dispose()
      mat.dispose()
    })
  })

  describe('UFO Studies heightBar and views guards', () => {
    it('heightBar terminates immediately for zero, negative, non-finite, and tiny positive heights', () => {
      expect(heightBar(0).children).toHaveLength(0)
      expect(heightBar(-10).children).toHaveLength(0)
      expect(heightBar(Number.NaN).children).toHaveLength(0)
      expect(heightBar(Number.POSITIVE_INFINITY).children).toHaveLength(0)

      // Tiny positive heights must remain bounded to at most 11 children (pole + <= 10 ticks).
      const tiny = heightBar(1e-12)
      expect(tiny.children.length).toBeGreaterThan(0)
      expect(tiny.children.length).toBeLessThanOrEqual(11)

      const normal = heightBar(100)
      expect(normal.children.length).toBe(2)
    })
  })

  describe('spaceBaseOrbitFrame edge resilience', () => {
    it('returns strictly finite camera framing for empty, non-finite, or degenerate inputs', () => {
      const empty = spaceBaseOrbitFrame([], 48, 16 / 9, () => 2)
      expect(Number.isFinite(empty.distance)).toBe(true)
      expect(empty.eye.toArray().every(Number.isFinite)).toBe(true)
      expect(empty.target.toArray().every(Number.isFinite)).toBe(true)

      const badPoints = [
        new Vector3(Number.NaN, 1, 2),
        new Vector3(0, Number.POSITIVE_INFINITY, 0),
      ]
      const onlyBad = spaceBaseOrbitFrame(badPoints, Number.NaN, 0, () => Number.NaN)
      expect(Number.isFinite(onlyBad.distance)).toBe(true)
      expect(onlyBad.eye.toArray().every(Number.isFinite)).toBe(true)
      expect(onlyBad.target.toArray().every(Number.isFinite)).toBe(true)

      const mixed = [
        new Vector3(Number.NaN, 0, 0),
        new Vector3(-10, 4, -8),
        new Vector3(12, 9, 10),
      ]
      const frame = spaceBaseOrbitFrame(mixed, -10, Number.NaN, () => Number.NaN)
      expect(Number.isFinite(frame.distance)).toBe(true)
      expect(frame.distance).toBeGreaterThan(0)
      expect(frame.eye.toArray().every(Number.isFinite)).toBe(true)
      expect(frame.target.toArray().every(Number.isFinite)).toBe(true)
    })
  })

  describe('WebGPU deferred disposal and lifecycle teardown contracts', () => {
    it('defers replaced geometry disposal in planetScene, atmosphereScene, and spaceBasesWorkbench', () => {
      const planetSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/planetScene.ts'), 'utf8')
      expect(planetSrc).toContain('deferTextureDispose(previousTerrain)')
      expect(planetSrc).toContain('deferTextureDispose(previousFlow)')

      const atmoSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/atmosphereScene.ts'), 'utf8')
      expect(atmoSrc).toContain('deferTextureDispose(previousTerrain)')
      expect(atmoSrc).toContain('deferTextureDispose(previousFlow)')
      expect(atmoSrc).toContain('deferTextureDispose(previousOcean)')

      const basesSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/spaceBasesWorkbench.ts'), 'utf8')
      expect(basesSrc).toContain('deferTextureDispose(previousGround)')
    })

    it('retires live VehicleLab teardowns, clears retired queue on unmount, and deletes window.vehicleLab', () => {
      const src = readFileSync(resolve(ROOT, 'src/dev/vehicleLab/lab.ts'), 'utf8')
      expect(src).toContain('clearRetired')
      expect(src).toContain('retire(...dropped)')
      expect(src).toContain('delete (window as { vehicleLab?: unknown }).vehicleLab')
      expect(src).toContain('sound.context.close().catch(() => {})')
      expect(src).toContain('sound.context.resume().catch(() => {})')
    })

    it('scopes UfoViews ground material per instance and retires benchExtras in ufoStudies', () => {
      const viewsSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/ufoStudiesViews.ts'), 'utf8')
      expect(viewsSrc).toContain('private groundMat?:')
      expect(viewsSrc).toContain('this.groundMat?.dispose()')
      expect(viewsSrc).not.toContain('let groundMat:')

      const studiesSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/ufoStudies.ts'), 'utf8')
      expect(studiesSrc).toContain('retire(child)')
      expect(studiesSrc).toContain('resolveTimestampsAsync')
    })

    it('clamps asin input and guards frame interval / FPS division in Alpine ascent scene', () => {
      const alpineSrc = readFileSync(resolve(ROOT, 'src/dev/theLab/alpine/scene/index.ts'), 'utf8')
      expect(alpineSrc).toContain('Math.asin(clamp(direction.y, -1, 1))')
      expect(alpineSrc).toContain('mean > 0 ? Math.round(1000 / mean) : 0')
      expect(alpineSrc).toContain('if (previous && now > previous)')
    })
  })
})
