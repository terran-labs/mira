import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { FLORA, SWAP_IN, SWAP_IN_BELOW, SWAP_OUT } from '../../src/world/terrain/flora'
import { generateTerrain } from '../../src/world/terrain/generate'
import { COVER_LEVELS, GroundCover, layerShapes, swapEnd } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

/**
 * The bug this catches (#1035, the owner, 24 December 2026: "Your darker grass is still popping in and out"):
 * plants are sorted into full and far shapes only every few metres of travel, so whatever differs between the
 * two shapes changes in one frame for a whole strip of them, several times a second at driving speed.
 */
describe('a plant is already its far shape where it swaps (#1035)', () => {
  const worlds: [string, () => ReturnType<(typeof FLORA)[number]['layers']>][] = [
    ...Object.keys(FLORA).map(Number).map((look): [string, () => ReturnType<(typeof FLORA)[number]['layers']>] => [`look ${look}`, () => FLORA[look].layers(510)]),
    ['look 2 with its lake', () => FLORA[2].layers(510, true)],
  ]
  it.each(worlds)('%s: the full shape carries its far shape, vertex for vertex', (_name, layers) => {
    for (const spec of layers()) for (const { geometry, far } of layerShapes(spec)) {
      if (!far || far === geometry) continue
      const mark = geometry.getAttribute('aShape'), kept: number[] = []
      let unmarked = 0
      for (let i = 0; i < mark.count; i++) {
        // What stays at the swap: the far copy, or the plain blades of a tuft whose extra ones (-1) have shrunk away.
        if (mark.getZ(i) < SWAP_IN_BELOW || mark.getZ(i) >= 0) kept.push(i)
        if (mark.getZ(i) >= 0) unmarked++
      }
      expect(unmarked === 0 || unmarked === kept.length, 'a shape is either marked throughout or its own far blades').toBe(true)
      for (const key of ['position', 'color', 'aShape']) {
        const a = geometry.getAttribute(key), b = far.getAttribute(key)
        expect(kept.length).toBe(b.count)
        for (let i = 0; i < b.count; i++) for (let k = 0; k < a.itemSize; k++) {
          const z = key === 'aShape' && k === 2 && !unmarked ? -SWAP_IN : 0
          // A colour's fourth number is where the blade reads the wheel tracks; without one it is the plant's middle, 0.
          expect(a.getComponent(kept[i], k) + z).toBeCloseTo(k < b.itemSize ? b.getComponent(i, k) : 0, 5)
        }
      }
      // A glow keeps clear of the marks, or a glowing tip would be read as part of the other shape.
      for (let i = 0; i < mark.count; i++) {
        const z = mark.getZ(i), glow = z < SWAP_IN_BELOW ? z - SWAP_IN : z < -2 ? z - SWAP_OUT : z
        expect(glow).toBeGreaterThanOrEqual(-1); expect(glow).toBeLessThanOrEqual(1)
      }
    }
  })

  interface DrawLayer {
    kind: string; swaps: boolean; step: number; drawnX: number; drawnZ: number
    batches: { near: { drawn: number }; far: { drawn: number; originArr: Float32Array; paramArr: Float32Array } | null }[]
  }
  // Time to sort every layer in the frame it falls due, and none to spare, so each sort but the first of a frame waits.
  const drives = [
    { slice: Infinity, fps: 60, speed: 30 }, { slice: 0, fps: 60, speed: 30 },
    { slice: 0, fps: 30, speed: 20 }, { slice: 0, fps: 30, speed: 40 },
  ]
  it.each([['alpine', 894493, { alpineRevision: 2, alpineGeomorph: 1, alpineRelief: 4 }], ['archipelago', 853714, {}]] as const)(
    '%s: no plant is drawn far before it is wholly its far shape, however long a sort waits', (planet, seed, settings) => {
      applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
      const data = generateTerrain(seed, { ...currentTerrainSettings(), ...settings })
      const camera = new THREE.PerspectiveCamera()
      const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera)
      const start = data.layout.spawns[0], layers = () => (cover as unknown as { layers: DrawLayer[] }).layers
      const drive = (d: number) => camera.position.set(start.x + d * Math.sin(Math.PI / 12), 0, start.z + d * Math.cos(Math.PI / 12))
      try {
        // A phone's distance on High and a computer's.
        for (const detailNear of [14, 24]) for (const { slice, fps, speed } of drives) {
          const name = `${detailNear} m, ${speed} m/s, ${fps} frames a second, ${slice ? 'time to spare' : 'no time'}`
          cover.setBudget({ ...COVER_LEVELS[3], detailNear })
          cover.sliceMs = Infinity
          drive(24); cover.update(1 / 60); cover.update(1 / 60)
          cover.sliceMs = slice
          let seen = 0, full = 0, soonest = Infinity, behind = 0
          // Out across the meadow and back over the same ground.
          const stride = speed / fps, half = Math.ceil(60 / stride)
          for (let k = 1; k <= half * 2; k++) {
            drive(24 + stride * (k <= half ? k : half * 2 - k))
            cover.update(1 / fps)
            // The draw lists as they stand: calling stats() would sort them afresh every frame.
            for (const layer of layers()) {
              behind = Math.max(behind, Math.hypot(camera.position.x - layer.drawnX, camera.position.z - layer.drawnZ) - layer.step)
              if (!layer.swaps) continue
              for (const { near, far } of layer.batches) {
                full += near.drawn
                if (!far) continue
                for (let i = 0; i < far.drawn; i++) {
                  const away = Math.hypot(far.originArr[i * 3] - camera.position.x, far.originArr[i * 3 + 2] - camera.position.z)
                  soonest = Math.min(soonest, away - swapEnd(detailNear, far.paramArr[i * 4]))
                  seen++
                }
              }
            }
          }
          expect(seen, name).toBeGreaterThan(0)
          expect(full, name).toBeGreaterThan(0)
          expect(soonest, name).toBeGreaterThanOrEqual(0)
          // Every layer gets its turn: at worst each waits for all the others once, a frame each.
          expect(behind, name).toBeLessThanOrEqual(layers().length * stride)
        }
      } finally {
        cover.dispose()
        applyPlanet('volcanic', 1, { nameSeed: 0 })
      }
    })
})
