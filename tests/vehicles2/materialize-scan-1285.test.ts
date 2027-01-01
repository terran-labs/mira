import {beforeAll, describe, expect, it} from 'vitest'
import * as T from 'three/webgpu'
import {defaultForChannel, params} from '../../shared/params'
import {initPhysics} from '../../src/core/physics'
import {createVehicle, VEHICLE_KINDS} from '../../src/vehicles'
import {Materialize} from '../../src/vehicles/effects/Materialize'
import {ArrivalLook, RELEASE_SECONDS} from '../../src/vehicles/effects/arrivalLook'
import type {GroundPatch} from '../../src/world/terrain/groundPatch'
import {buildStages, shaderScopeErrors} from '../lib/shaderScope'
import {harness} from './harness'

beforeAll(initPhysics)

describe('materialization scan (#1285)', () => {
  it.each(VEHICLE_KINDS.map(v => v.kind))('keeps the %s column inside its footprint as the eye retreats', kind => {
    const h = harness()
    const camera = new T.PerspectiveCamera()
    Object.assign(h.game, {camera})
    const v = createVehicle(h.game, h.terrain, kind, new T.Vector3(0, 1, 0), .6)
    const m = new Materialize(h.game, h.terrain)
    try {
      void m.begin(v)
      for (const aspect of [1.6, .46]) {
        camera.aspect = aspect
        let last = v.hullPlanRadius()
        for (const distance of [6, 40, 100, 400]) {
          camera.position.set(0, 2, distance)
          m.update(1/60)
          const beams: T.Mesh[] = []
          h.game.scene.traverseVisible(o => {
            if (o instanceof T.Mesh && (o.material as T.Material).name === 'arrival-beam') beams.push(o)
          })
          expect(beams).toHaveLength(1)
          const radius = beams[0].scale.x
          expect(radius).toBeGreaterThan(0)
          expect(radius).toBeLessThanOrEqual(last)
          last = radius
        }
      }
    } finally {
      m.dispose()
      v.dispose()
    }
  })

  it('follows a slope and removes every visible scan mesh after release or cancellation', () => {
    const terrain = {size: 100, heightAt: (x: number) => x * .25}
    const look = new ArrivalLook(1, terrain as never)
    const root = new T.Group()
    const hull = new T.Mesh(new T.BoxGeometry(2, 2, 4), new T.MeshBasicMaterial())
    root.add(hull)
    const visible = () => {
      const meshes: T.Mesh[] = []
      for (const tree of [look.object, root]) tree.traverseVisible(o => {
        if (o instanceof T.Mesh && o !== hull) meshes.push(o)
      })
      return meshes
    }
    try {
      expect(visible()).toHaveLength(0)
      for (const end of ['release', 'cancel'] as const) {
        look.start({object:root, colors:{body:0x224488, accent:0x55ddff}}, false)
        look.update(.01, .35, 0, 1, 1)
        expect(visible()).toContain(look.beam)
        const {index, drawRange} = look.ground.geometry
        const pos = look.ground.geometry.getAttribute('position')
        look.ground.updateMatrixWorld()
        const p = new T.Vector3()
        const drawn = new Set(index!.array.slice(drawRange.start, drawRange.start + drawRange.count))
        expect(drawn.size).toBeGreaterThan(0)
        for (const i of drawn) {
          p.fromBufferAttribute(pos, i).applyMatrix4(look.ground.matrixWorld)
          expect(p.y - terrain.heightAt(p.x)).toBeGreaterThanOrEqual(0)
          expect(p.y - terrain.heightAt(p.x)).toBeLessThan(.15)
        }
        look[end]()
        look.update(RELEASE_SECONDS + .1, 1, 0, 1, 1)
        expect(visible()).toHaveLength(0)
      }
    } finally {
      look.dispose()
      hull.geometry.dispose()
      hull.material.dispose()
    }
  })

  it('keeps the light over a crest between two samples on a slope (#1472)', () => {
    // A 1 m terrain grid can put a crest halfway along a 2 m light edge.
    let spacing = 1, liquid = -Infinity
    const terrain = {
      size: 2048, renderCellSize: 4, version: 0,
      heightAt: (x: number) => x * .5,
      renderHeightAt(x: number, z: number) {
        const ridge = this.version === 0 ? x === 1 : x === 1.5 && z === 1.5
        return this.heightAt(x) + (spacing < 2 && ridge ? .26 : 0)
      },
      liquidHeightAt: () => liquid,
      updateGroundPatch(_x: number, _z: number, _radius: number, patch: GroundPatch) {
        const changed = patch.spacing !== spacing
        patch.spacing = spacing
        return changed
      },
    }
    const look = new ArrivalLook(2, terrain as never)
    try {
      look.start({object: new T.Group(), colors: {body: 0, accent: 0xffffff}}, false)
      const height = (x: number, z = .25) => {
        look.ground.updateMatrixWorld()
        const ray = new T.Raycaster(new T.Vector3(x, 10, z), new T.Vector3(0, -1, 0))
        return ray.intersectObject(look.ground)[0].point.y
      }
      look.update(.12, .4, 0, 1, 1)
      expect(height(1)).toBeGreaterThan(terrain.renderHeightAt(1, .25))
      expect(height(0, 9.9)).toBeGreaterThan(terrain.heightAt(0))
      spacing = .5
      look.update(.12, .4, 0, 1, 1)
      terrain.version++
      look.update(.12, .4, 0, 1, 1)
      expect(height(1.5, 1.5)).toBeGreaterThan(terrain.renderHeightAt(1.5, 1.5))
      expect(height(0)).toBeLessThan(.15)
      liquid = 3
      look.update(.12, .4, liquid, 1, 1)
      const waterHeight = height(1)
      spacing = 2
      look.update(.12, .4, liquid, 1, 1)
      expect(height(1)).toBeCloseTo(waterHeight)
      liquid = -Infinity
      look.update(.12, .4, 0, 1, 1)
      expect(height(0) - terrain.heightAt(0)).toBeCloseTo(waterHeight - 3)
    } finally { look.dispose() }
  })

  it('builds both shader backends without fragment samplers and keeps channel defaults identical', () => {
    const h = harness()
    const m = new Materialize(h.game, h.terrain)
    try {
      const seen = new Set<string>()
      for (const mesh of m.precompileMeshes()) {
        const name = (mesh.material as T.Material).name
        if (!['arrival-beam','arrival-ghost','arrival-ground'].includes(name) || seen.has(name)) continue
        seen.add(name)
        for (const [lang, Builder] of [['wgsl', T.WGSLNodeBuilder], ['glsl', T.GLSLNodeBuilder]] as const) {
          const {vertex, fragment} = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang), name).toEqual([])
          // GLSL always declares default sampler precision. Only bindings consume slots.
          expect(fragment).not.toMatch(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler\w*|:\s*(?:sampler|texture_)\w*/)
        }
      }
      expect(seen.size).toBe(3)
      for (const {def} of params.all()) if (def.id.startsWith('materialize.')) {
        expect(defaultForChannel(def, 'beta'), def.id).toEqual(defaultForChannel(def, 'production'))
      }
    } finally { m.dispose() }
  })
})
