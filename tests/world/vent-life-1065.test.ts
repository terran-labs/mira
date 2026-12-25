import { describe, expect, it } from 'vitest'
import { MeshStandardNodeMaterial, Scene, Vector3 } from 'three/webgpu'
import { chooseVentDetail, ventField, ventVisitors, type FieldSite } from '../../src/world/terrain/ventField'
import { lanternMinnow, ventShrimp, ventWorm } from '../../src/world/terrain/ventShapes'
import { stageVent, buildVentEcosystemLayout } from '../../src/world/terrain/ventFauna'
import { Chimneys } from '../../src/world/terrain/thermalVents'
import type { HeightSampler } from '../../src/world/terrain/sampler'
import { expectSteadyColour } from './projectedAnimalColour'

describe('life on the smokers', () => {
  it('keeps each animal’s colour across the three distances', () => {
    for (const [name, build] of Object.entries({ ventShrimp, lanternMinnow, ventWorm })) {
      const levels = ([0, 1, 2] as const).map(level => [build(level)])
      try {
        expectSteadyColour(name, levels, 'x')
      } finally {
        for (const [shape] of levels) shape.dispose()
      }
    }
  })

  it('switches the chimney outline during a vertical dive without moving the rock or rebuilding its buffers', () => {
    const sampler = { data: { size: 2048 }, heightAt: () => -60 } as unknown as HeightSampler
    const sites = [{ x: 0, y: -60, z: 0, height: 4 }]
    const stone = new MeshStandardNodeMaterial()
    const pipes = new Chimneys(new Scene(), stone)
    const geometry = pipes.mesh.geometry
    const buffer = geometry.index!
    const at = (y: number) => {
      pipes.update(sites, { x: 0, y, z: 0 }, sampler, true)
      expect(pipes.mesh.visible).toBe(true)
      expect(geometry.index).toBe(buffer)
      const { start, count } = geometry.drawRange
      expect(count).toBeGreaterThan(0)
      expect(start + count).toBeLessThanOrEqual(buffer.count)
      return count
    }
    try {
      const distant = at(-10)
      const uploads = pipes.uploadCount
      const close = at(-58)
      expect(close).toBeGreaterThan(distant)
      expect(at(-10)).toBe(distant)
      expect(pipes.uploadCount).toBe(uploads)
    } finally {
      pipes.dispose()
      stone.dispose()
    }
  })

  it('lets the gills reopen beside a parked visitor and keeps them still on a paused clock', () => {
    const reef: FieldSite = { x: 5, y: -9, z: 23, detail: 0, swimmerStart: 0, swimmerCount: 2, wormStart: 0, wormCount: 1 }
    const out = new Float32Array(4)
    const at = (t: number, present = true) => {
      ventVisitors([reef], out, t, present ? [reef] : [])
      return out[3]
    }
    const resting = at(10)
    const folded = at(10.5)
    expect(folded).toBeGreaterThan(resting)
    expect(at(10.5)).toBe(folded)
    expect(at(15)).toBe(resting)
    expect(at(16,false)).toBe(0)
    at(17)
    expect(at(17.5)).toBe(folded)
  })

  it('stages only the selected animal in the solar laboratory, with no world', () => {
    for (const kind of ['minnow','shrimp','worm'] as const) for (const lod of [0,1,2] as const) {
      const stage = stageVent(kind, lod)
      try {
        stage.setTime(1)
        const g = stage.object.geometry
        expect(stage.object.visible).toBe(true)
        const source = kind === 'shrimp' ? ventShrimp(lod) : kind === 'minnow' ? lanternMinnow(lod) : ventWorm(lod)
        try {
          expect(g.drawRange.count).toBe(source.index!.count)
          if (kind === 'worm') continue
          const { start, count } = g.drawRange
          const surf = g.getAttribute('aCritSurf')
          for (let i = start; i < start + count; i++) {
            expect(surf.getX(g.index!.getX(i))).toBe(Number(kind === 'minnow'))
          }
        } finally { source.dispose() }
      } finally { stage.dispose() }
    }
  })

  it('keeps the same animals on a phone when the rest of the school is omitted', () => {
    const sampler = { data: { size: 2048 }, heightAt: () => -11 } as unknown as HeightSampler
    const site = { x: 73, y: -11, z: 189, height: 4 }
    const here = buildVentEcosystemLayout([site], site, sampler, 0)
    const phone = buildVentEcosystemLayout([site], site, sampler, 0, true)
    expect(phone.creatures.length).toBeGreaterThan(0)
    expect(phone.creatures).toEqual(here.creatures.slice(0, phone.creatures.length))
    expect(phone.worms).toEqual(here.worms.slice(0, phone.worms.length))
    // A partial pair would replace the last minnow with its shrimp's transform.
    for (let i = 0; i < here.creatures.length; i += 2) {
      expect(here.creatures[i].figureEight).toBe(0)
      expect(here.creatures[i + 1].figureEight).toBe(1)
    }
  })

  it('keeps a lit, finite surface and a local light source at all distances', () => {
    const n = new Vector3()
    for (const model of [ventShrimp, lanternMinnow, ventWorm]) for (const lod of [0,1,2] as const) {
      const g = model(lod)
      const { position, normal, part } = g.attributes
      let dark = false, lit = false
      for (let i = 0; i < position.count; i++) {
        expect(n.fromBufferAttribute(position, i).length()).toBeLessThan(Infinity)
        expect(n.fromBufferAttribute(normal, i).length()).toBeCloseTo(1)
        if (part.getY(i) > 0) lit = true
        else dark = true
      }
      expect(dark && lit).toBe(true)
      g.dispose()
    }
  })

  it('draws every vent exactly once while diving, crossing the midpoint and pulling away', () => {
    const sites: FieldSite[] = [0, 9, 95].map((x,i) => ({
      x, y: -20, z: 0, detail: 2, swimmerStart: 16*i, wormStart: 20*i, swimmerCount: 16, wormCount: 20,
    }))
    for (const worms of [true, false]) {
      const field = ventField(worms)
      const g = field.geometry
      const part = g.attributes[worms ? 'aWormPart' : 'aCritSurf']
      for (const [x, y] of [[0, -20], [5,-20], [0, 25], [19,-20], [170,-20]]) {
        chooseVentDetail(sites, { x, y, z: 0 }, false)
        const near = sites.filter(s => s.detail === 0)
        expect(near.length).toBeLessThanOrEqual(1)
        if (x === 5) expect(near[0]).toBe(sites[1])
        if (y === 25) expect(near.length).toBe(0)
        field.select(sites, false)
        const slots = new Set<number>()
        const { start, count } = g.drawRange
        for (let i = start; i < start + count; i++) slots.add(part.getW(g.index!.getX(i)))
        expect(slots.size).toBe(sites.length)
        expect([...slots].every(Number.isFinite)).toBe(true)
      }
      g.dispose()
    }
  })
})
