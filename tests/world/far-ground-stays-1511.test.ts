/** The far ground stays on screen while the game changes its own graphics level in play (#1511). */
import * as THREE from 'three/webgpu'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { RtinTerrain } from '../../src/world/terrain/rtin/RtinTerrain'
import { buildRtinChunks } from '../../src/world/terrain/rtin/rtinMesh'
import { rtinDrawn, rtinFinest, rtinOn } from '../../src/world/terrain/rtin/rtinParams'
import { sealSeam, type HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { insetHoleCells, terrainInsets } from '../../src/world/terrain/terrainInsets'

const SIZE = 2048, N = 513, CELL = 4
type Asked = { key: string; levels: number[]; holes: Uint8Array | null }

afterEach(() => { vi.restoreAllMocks(); for (const p of [rtinFinest, rtinOn]) params.set(p.def.id, p.def.default) })
afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

it('draws the far ground it has until the pieces of another level are here, and then only those', async () => {
  const heights = Float32Array.from({ length: N * N }, (_, k) => 60 * Math.sin((k % N % (N - 1)) / 33) * Math.cos((Math.floor(k / N) % (N - 1)) / 22))
  const data = { heights, resolution: N, size: SIZE, cell: CELL }, listeners = new Set<(e: Event) => void>(), asked: Asked[] = []
  const worker = {
    postMessage: (m: unknown) => { asked.push(m as Asked) },
    addEventListener: (type: string, f: (e: Event) => void) => { if (type === 'message') listeners.add(f) },
    removeEventListener: (_: string, f: (e: Event) => void) => { listeners.delete(f) },
  }
  const answer = async ({ key, levels, holes }: Asked) => { const rtin = buildRtinChunks(data, levels, holes); for (const f of [...listeners]) f({ data: { key, rtin } } as MessageEvent); await new Promise(r => setTimeout(r, 0)) }
  const scene = new THREE.Scene(), material = new THREE.MeshBasicMaterial(), camera = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000)
  camera.position.set(0, 90, 0); camera.lookAt(500, 60, 0); camera.updateMatrixWorld(true)
  params.set(rtinOn.def.id, 1); params.set(rtinFinest.def.id, 2)
  const far = new RtinTerrain(scene, { data } as unknown as HeightSampler, camera, () => material, () => 0, undefined, () => worker)
  try {
    const pieces = () => scene.getObjectByName('terrain-rtin')!.children, shown = () => { far.update(); return pieces().filter(m => m.visible) }
    far.rebuild()
    expect([shown().length, rtinDrawn.ready], 'nothing before the first answer').toEqual([0, false])
    await answer(asked[0])
    const before = shown()
    expect([before.length > 0, rtinDrawn.ready, rtinDrawn.finest]).toEqual([true, true, 2])

    params.set(rtinFinest.def.id, 4)
    for (let i = 0; i < 3; i++) expect(shown(), 'while it waits').toEqual(before)
    expect([rtinDrawn.ready, rtinDrawn.finest, asked.length, asked[1].levels.at(-1)], 'asked once').toEqual([true, 2, 2, 4])
    // Back again before the answer: what stands is right, and the late answer is not wanted any more.
    params.set(rtinFinest.def.id, 2); shown()
    await answer(asked[1])
    expect([shown(), asked.length], 'a late answer').toEqual([before, 2])
    params.set(rtinFinest.def.id, 4); shown(); await answer(asked[2])
    // Paused here, the next picture still has all of it: nothing moves before the game goes on.
    expect([pieces().filter(m => m.visible), rtinDrawn.ready, rtinDrawn.finest], 'paused').toEqual([before, true, 2])
    expect([shown().length > 0, rtinDrawn.finest]).toEqual([true, 4])
    expect(pieces().filter(m => before.includes(m) || m.name === 'terrain-rtin-2m'), 'left over').toEqual([])
  } finally { far.dispose(); material.dispose() }
})

it('looks for the ground the caves draw themselves a cave at a time, while the driver goes on (#1559)', () => {
  applyPlanet('volcanic', 982014, { nameSeed: 1, fresh: true })
  const data = generateTerrain(982014, currentTerrainSettings()); sealSeam(data)
  const caves = terrainInsets(data).filter(i => i.ownSurface(data)).length, asked: Asked[] = [], camera = new THREE.PerspectiveCamera(62, 1.6, 0.5, 6000), material = new THREE.MeshBasicMaterial()
  expect(caves, 'a world with several caves').toBeGreaterThan(2)
  let worker: { postMessage(m: unknown): void; addEventListener(): void; removeEventListener(): void } | null = null
  params.set(rtinOn.def.id, 1); params.set(rtinFinest.def.id, 2)
  const far = new RtinTerrain(new THREE.Scene(), { data } as unknown as HeightSampler, camera, () => material, () => 0, undefined, () => worker)
  try {
    far.rebuild(); far.update()
    expect([rtinDrawn.ready, rtinDrawn.finest], 'made at once under the cover').toEqual([true, 2])
    worker = { postMessage: m => { asked.push(m as Asked) }, addEventListener() {}, removeEventListener() {} }
    // Every look at the clock finds a frame's share used up: one cave a frame.
    let ms = 0
    vi.spyOn(performance, 'now').mockImplementation(() => ms += 1.5)
    params.set(rtinFinest.def.id, 4)
    let frames = 0
    while (!asked.length && frames < 200) { far.update(); frames++; expect([rtinDrawn.ready, rtinDrawn.finest]).toEqual([true, 2]) }
    expect(frames, 'one frame a cave').toBeGreaterThanOrEqual(caves)
    expect(asked.length).toBe(1)
    expect(Buffer.from(asked[0].holes!).equals(Buffer.from(insetHoleCells(data)!)), 'all of their cells').toBe(true)
  } finally { far.dispose(); material.dispose() }
}, 30_000)
