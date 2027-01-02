import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { canonicalNameSeed, canonicalSeed } from '../../src/core/publicWorlds'
import type { SliceStep } from '../../src/core/sliced'
import { createTerrain } from '../../src/world'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import { FirstWorld } from '../../src/world/terrain/firstWorld'
import { LONG_SWEEPS, sweepName } from '../longSweeps'

/**
 * A lobby with nothing to do builds what the first step of the world would build at once (#866).
 * What a player would meet if this broke: a cave, a landmark or a reef that is missing, doubled or
 * in another place than for the others in the room, because of when they tapped; parts of the lobby's
 * world standing in the one they chose instead; or a lobby that stutters under their finger.
 */
beforeAll(initPhysics)
afterEach(() => {
  vi.unstubAllGlobals(); vi.restoreAllMocks()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const digest = (values: ArrayLike<number>) => {
  const bits = values instanceof Float32Array ? new Uint32Array(values.buffer, values.byteOffset, values.length) : values
  let h = 2166136261
  for (let i = 0; i < bits.length; i++) h = Math.imul(h ^ bits[i], 16777619)
  return `${values.length}:${h >>> 0}`
}

function choose(id: string) {
  applyPlanet(id, canonicalSeed(id), { nameSeed: canonicalNameSeed(id), source: 'preset', fresh: id === 'alpine' })
}

/** A first world with a vehicle standing at its start, as the lobby has it. */
function world(id: string) {
  // Animals stand where the room clock puts them; the caverns are cut by a clock that is the same every time.
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 24, 20))
  let looks = 0
  vi.spyOn(performance, 'now').mockImplementation(() => ++looks)
  choose(id)
  params.set('world.spaceBases', 2)
  const systems: System[] = []
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20000)
  const game = {
    scene: new THREE.Scene(), camera, world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  // The planet's curve is one for the page, and rivers are first judged against it as they are built: the same
  // for every world here, not flat for the first and the last world's for the rest.
  updateCurve(camera.position, 4096)
  const terrain = createTerrain(game, worldSeed.value) as Terrain & { followSeam(f: unknown): void }
  const { position } = terrain.materializationPoint?.() ?? terrain.spawnPoint(0)
  const body = game.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(position.x, position.y, position.z))
  const eye = new THREE.Vector3(position.x + 40, position.y + 30, position.z)
  camera.position.copy(eye)
  updateCurve(camera.position, (terrain as unknown as { data: { size: number } }).data.size)
  terrain.followSeam({ player: { body, shiftBy() {} }, camera: { shift() {} }, others: () => [] })
  return {
    game, terrain, systems, eye,
    ahead: () => terrain.aheadSteps!(camera.position, position),
    step() {
      for (const s of [...systems]) s.fixedUpdate?.(1 / 60)
      for (const s of [...systems]) s.update?.(1 / 60, 0)
      // As in play: much of the world looks again at what is in view only when the camera has moved.
      camera.position.x++
    },
  }
}
type World = ReturnType<typeof world>

/** Everything drawn and everything solid, in no order: when a thing was built is not part of the world, nor is where a hidden thing last stood, or a place kept for an instance nobody draws. */
function contents({ game }: World) {
  const all: string[] = []
  game.scene.updateMatrixWorld(true)
  game.scene.traverse(o => {
    if (!o.visible) { all.push([o.type, o.name, 'hidden'].join(' ')); return }
    const parts: (string | number)[] = [o.type, o.name, digest(Float32Array.from(o.matrixWorld.elements))]
    const mesh = o as THREE.InstancedMesh
    const drawn = mesh.isInstancedMesh ? mesh.count : (mesh.geometry as THREE.InstancedBufferGeometry | undefined)?.instanceCount ?? Infinity
    if (mesh.isInstancedMesh) parts.push(mesh.count, digest(mesh.instanceMatrix.array.subarray(0, 16 * drawn)))
    if (mesh.isMesh) {
      for (const [name, a] of Object.entries(mesh.geometry.attributes)) {
        const { array, itemSize } = a as THREE.BufferAttribute
        parts.push(name, digest((a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute ? array.subarray(0, itemSize * drawn) : array))
      }
      if (mesh.geometry.index) parts.push(digest(mesh.geometry.index.array))
    }
    all.push(parts.join(' '))
  })
  game.world.forEachCollider(c => {
    const p = c.translation(), q = c.rotation()
    all.push(['solid', c.shapeType(), p.x, p.y, p.z, q.x, q.y, q.z, q.w].join(' '))
  })
  return all.sort()
}
/** The plants round the player, which the first step draws whole. */
const plants = (w: World) => contents(w).filter(line => line.includes(' aOrigin '))
const SETTLED = 4
/** The side structures, the far ground and the waterfalls come over the next few steps, however the first was built. */
const settle = (w: World) => { for (let i = 0; i < SETTLED; i++) w.step(); return contents(w) }
const geometries = ({ game }: World) => {
  const found = new Set<THREE.BufferGeometry>()
  game.scene.traverse(o => { if ((o as THREE.Mesh).isMesh) found.add((o as THREE.Mesh).geometry) })
  return found
}

describe('the lobby while the first step is built', () => {
  const soon = () => new Promise(resolve => setTimeout(resolve, 40))
  function work() {
    const log = { steps: 0, closed: false }
    const steps = function* (): Generator<SliceStep, void> {
      try { for (;;) { log.steps++; const until = performance.now() + 2; while (performance.now() < until); yield } } finally { log.closed = true }
    }
    return { log, job: steps() }
  }

  it('waits for a finger on the galaxy, goes on after it, and ends at the tap', async () => {
    const { log, job } = work()
    let lobby: 'free' | 'held' | 'over' = 'held'
    const done = new FirstWorld().idle(job, () => lobby)
    await soon()
    expect(log.steps).toBe(0)
    lobby = 'free'
    await vi.waitFor(() => expect(log.steps).toBeGreaterThan(5), { timeout: 10_000 })
    lobby = 'over'
    await done
    expect(log.closed).toBe(true)
    const steps = log.steps
    await soon()
    expect(log.steps).toBe(steps)
  })
})

describe('the first step, built ahead of the tap', () => {
  const verifyStops = (id: string, stops: readonly (number | string)[]) => {
    const plain = world(id)
    const before = contents(plain)
    plain.step()
    const grown = plants(plain), map = plain.terrain.mapColourAt!(100, 100)
    expect(contents(plain)).not.toEqual(before)
    const expected = settle(plain)

    const whole = world(id)
    const job = whole.ahead()
    let count = 0
    while (!job.next().done) count++
    expect(count).toBeGreaterThan(100)
    const stood = contents(whole).length
    expect(stood, 'something was built ahead').toBeGreaterThan(before.length)
    whole.step()
    expect(plants(whole)).toEqual(grown)
    expect(settle(whole)).toEqual(expected)
    expect(whole.terrain.mapColourAt!(100, 100)).toBe(map)

    for (const share of stops) {
      const part = world(id), cut = part.ahead()
      if (typeof share === 'number') for (let i = 0; i < count * share; i++) cut.next()
      else {
        const stands = () => part.game.scene.getObjectByName(share) !== undefined
        expect(stands(), `${share} before anything is built ahead`).toBe(false)
        while (!stands()) expect(cut.next().done, `${share} never stood`).toBeFalsy()
      }
      cut.return(undefined)
      part.step()
      expect(plants(part), `plants, stopped at ${share}`).toEqual(grown)
      expect(settle(part), `stopped at ${share}`).toEqual(expected)
    }
  }

  // Keep one representative mid-build interruption blocking on every run; run the full multi-biome
  // and stop-fraction matrix in `npm run test:sweeps` so this file stops dominating suite wall time.
  it('alpine: is the step built at once when a tap stops it mid-build', () => {
    verifyStops('alpine', [0.55])
  }, 240_000)

  for (const [id, stops] of [['alpine', [0.2, 0.9]], ['archipelago', ['benthic-rock', 'seabed-cobbles', 0.65, 0.75]], ['desert', [0.35]], ['swamp', [0.8]]] as const) {
    it.runIf(LONG_SWEEPS)(sweepName(true, `${id}: is the step built at once, wherever a tap stops it`), () => {
      verifyStops(id, stops)
    }, 240_000)
  }

  it('is gone with its world when another one is tapped', async () => {
    const swap = async (w: World) => {
      w.game.camera.position.copy(w.eye)
      const old = geometries(w), let_go = new Set<THREE.BufferGeometry>()
      for (const g of old) g.addEventListener('dispose', () => let_go.add(g))
      choose('desert')
      params.set('world.spaceBases', 2)
      await vi.waitFor(() => { expect(w.terrain.lookIndex!()).toBe(1); expect(w.terrain.ready).toBe(true) }, { timeout: 60_000 })
      w.step()
      const now = geometries(w)
      return { contents: contents(w), kept: [...old].filter(g => !let_go.has(g) && !now.has(g)).length }
    }
    const stepped = world('archipelago')
    stepped.step()
    const expected = await swap(stepped)

    // Everything but the last caves is built, and the job is still open: it builds nothing in the next world.
    const w = world('archipelago'), job = w.ahead()
    const mapped = () => (w.terrain as unknown as { mapGrid?: Uint32Array }).mapGrid !== undefined
    while (!mapped()) expect(job.next().done).toBeFalsy()
    const got = await swap(w)
    expect(got.contents).toEqual(expected.contents)
    expect(got.kept).toBeLessThanOrEqual(expected.kept)
    expect(job.next().done).toBe(true)
    expect(contents(w)).toEqual(got.contents)
  }, 240_000)
})
