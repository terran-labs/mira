/**
 * A world entered with the network gone opens with pieces missing (#1008). Each piece must arrive by
 * itself once it can be fetched: a failed fetch followed by a successful one ends with the real thing in
 * place, and a truck that gets its body late is not moved by it. Opening a card fetches only that world.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { PIECE_RETRY_MS } from '../../src/core/pieceRetry'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from '../vehicles2/harness'

const net = vi.hoisted(() => ({ up: false, asked: [] as string[] }))
const fetched = vi.hoisted(() => (name: string) => {
  net.asked.push(name)
  if (!net.up) throw new TypeError(`Failed to fetch dynamically imported module: ${name}`)
})
vi.mock('../../src/vehicles/cyber/cyberPieces', async original => {
  const real = await original<typeof import('../../src/vehicles/cyber/cyberPieces')>()
  return { loadCyberPieces: async (config: number) => { fetched('cyber'); return real.loadCyberPieces(config) } }
})
vi.mock('../../src/vehicles/omega/stockBase', async original => {
  const real = await original<typeof import('../../src/vehicles/omega/stockBase')>()
  // The generated shape: the model files have no address here, and three's loader never answers a second
  // request for an address that threw.
  return { ...real, loadOmegaShape: async () => { fetched('omega'); return [real.stockOmegaBase(), null] } }
})
vi.mock('../../src/world/terrain/pbrTerrainPackLoad', () => ({
  fetchAndTranscodeTerrainPack: async () => {
    fetched('ground')
    return { texture: new THREE.CompressedArrayTexture([], 4, 4, 8, THREE.RGBA_ASTC_4x4_Format), url: '', wireBytes: 1, fetchMs: 0, transcodeMs: 0, totalMs: 0 }
  },
}))
vi.mock('../../src/world/terrain/fireFlora/FireFlora', () => { net.asked.push('fire plants'); return {} })
vi.mock('../../src/world/terrain/mireFlora/grove', () => { net.asked.push('mire plants'); return {} })

import { createVehicle } from '../../src/vehicles'
import { attachTerrainPbrRenderer, ensureTerrainPbrPackLoaded, onTerrainPbrStateChange, pbrRocksActive, retryTerrainPbrPack } from '../../src/world/terrain/pbrTerrainPacks'
import { fetchWorldPieces } from '../../src/world/terrain/worldPieces'

beforeAll(initPhysics)
let now = 1000
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise(done => setImmediate(done)) }
beforeEach(() => {
  net.up = false; net.asked.length = 0
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  // The bodies and the pack are fetched in a browser only. The physics engine reads its clock off the window.
  vi.stubGlobal('window', { performance, location: { origin: 'http://localhost' }, addEventListener() {}, removeEventListener() {} })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('pieces that could not be fetched arrive later (#1008)', () => {
  it.each(['cyber', 'omega'] as const)('%s: the stand-in becomes the real body without moving the truck', async kind => {
    const h = harness()
    // The player's own truck, in view: it is never out of sight, so the body has to mount there (#1025's exception).
    ;(h.game as unknown as { worldInView: boolean }).worldInView = true
    const truck = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.8, 0), 0.4, 0, true) as Vehicle & { bodyReady: boolean }
    const pose = () => JSON.stringify([truck.body.translation(), truck.body.rotation(), truck.body.linvel(), truck.body.numColliders(), truck.body.mass()])
    await vi.waitFor(() => expect(net.asked).toEqual([kind]), 20_000); await settle()
    truck.update(1 / 60, 1)
    expect(truck.bodyReady).toBe(false)
    const before = pose()

    net.up = true
    truck.update(1 / 60, 1); await settle()
    expect(net.asked, 'it waits out the pause').toEqual([kind])
    now += PIECE_RETRY_MS
    truck.update(1 / 60, 1)
    await vi.waitFor(() => expect(truck.bodyReady).toBe(true), 20_000)
    expect(pose()).toBe(before)

    // Nothing more to ask for once the body is on.
    const asked = net.asked.length
    now += PIECE_RETRY_MS * 3
    truck.update(1 / 60, 1); await settle()
    expect(net.asked).toHaveLength(asked)
    truck.dispose()
  }, 60_000)

  it.each(['cyber', 'omega'] as const)('%s: the body mounts only once everything it draws with has been built', async kind => {
    const h = harness()
    const looks: THREE.Object3D[] = []
    let expose: (draw: () => void) => void = () => {}
    let built: (ok: boolean) => void = () => {}
    Object.assign(h.game, {
      worldInView: true,
      prepareInPlay: (look: THREE.Object3D, show: typeof expose) => { looks.push(look); expose = show; return new Promise<boolean>(resolve => { built = resolve }) },
    })
    const truck = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.8, 0), 0.4, 0, true) as Vehicle & { bodyReady: boolean }
    await vi.waitFor(() => expect(net.asked).toEqual([kind]), 20_000); await settle()
    net.up = true
    now += PIECE_RETRY_MS
    truck.update(1 / 60, 1)
    await vi.waitFor(() => expect(looks).toHaveLength(1), 20_000)
    truck.update(1 / 60, 1); await settle()
    expect(truck.bodyReady, 'mounted before its pipelines were built').toBe(false)
    // Cyber's own new body waits hidden on the truck; Omega's parked twin stays out of the scene.
    if (kind === 'cyber') expect([truck.object.children.includes(looks[0]), looks[0].visible]).toEqual([true, false])
    else expect(looks[0].parent).toBeNull()
    // The same materials every frame: one dressed anew for each draw is built for each draw, and the wait never ends.
    // Shown for the draw and hidden again, as the preparation does.
    const worn = () => {
      const all = new Set<unknown>(), look = looks[0], shown = look.visible
      look.visible = true
      expose(() => look.traverseVisible(o => { if (o instanceof THREE.Mesh) all.add(o.material) }))
      look.visible = shown
      return all
    }
    const first = worn(), second = worn()
    expect(first.size).toBeGreaterThan(0)
    expect([...second].filter(material => !first.has(material))).toEqual([])
    built(true)
    await vi.waitFor(() => expect(truck.bodyReady).toBe(true), 20_000)
    if (kind === 'cyber') expect(looks[0].visible).toBe(true)
    truck.dispose()
  }, 60_000)

  it('the ground keeps its generated look, then takes the pack when it can be fetched', async () => {
    const changes: boolean[] = []
    const stop = onTerrainPbrStateChange(() => changes.push(pbrRocksActive('alpine')))
    attachTerrainPbrRenderer({} as THREE.WebGPURenderer)
    await ensureTerrainPbrPackLoaded('alpine')
    expect(pbrRocksActive('alpine')).toBe(false)

    // Still away after the first pause: asked again, and the ground is not rebuilt for nothing.
    now += PIECE_RETRY_MS
    retryTerrainPbrPack('alpine'); await settle()
    expect(net.asked).toEqual(['ground', 'ground'])
    expect(changes).toEqual([false])

    net.up = true
    retryTerrainPbrPack('alpine'); await settle()
    expect(net.asked, 'it waits out the pause').toHaveLength(2)
    now += PIECE_RETRY_MS
    retryTerrainPbrPack('alpine'); await settle()
    expect(pbrRocksActive('alpine')).toBe(true)
    expect(changes).toEqual([false, true])
    stop()
  })
})

it('opening a card fetches that world\'s own pieces and nobody else\'s', async () => {
  await fetchWorldPieces('desert')
  await fetchWorldPieces('alpine')
  expect(net.asked).toEqual([])
  await fetchWorldPieces('volcanic')
  expect(net.asked).toEqual(['fire plants'])
  await fetchWorldPieces('mire')
  expect(net.asked).toEqual(['fire plants', 'mire plants'])
})
