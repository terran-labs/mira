import {beforeAll, describe, expect, it} from 'vitest'
import * as T from 'three/webgpu'
import {defaultForChannel, params} from '../../shared/params'
import {initPhysics} from '../../src/core/physics'
import {createVehicle, VEHICLE_KINDS} from '../../src/vehicles'
import {Materialize} from '../../src/vehicles/effects/Materialize'
import {ArrivalLook, RELEASE_SECONDS} from '../../src/vehicles/effects/arrivalLook'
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
        const pos = look.ground.geometry.getAttribute('position')
        look.ground.updateMatrixWorld()
        const p = new T.Vector3()
        for (let i = 0; i < pos.count; i++) {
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
