/**
 * The Murmur (issue #1094): every player in a room sees the same drawing.
 *
 * The bug this catches: a player who joins late, or whose phone draws three times slower,
 * sees the flock doing something different from the rest of the room. The shader moves every
 * bird from the frame alone, so two clients with equal frames draw equal flocks.
 */
import { expect, it } from 'vitest'
import { BoxGeometry, Mesh, MeshBasicMaterial, Color, Scene, Vector3, type InstancedBufferAttribute } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { CREATURE_SOURCES } from '../../src/world/guide/creatures'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { mountMurmur } from '../../src/world/murmur/mount'
import { sampleVehicleShape } from '../../src/world/murmur/shape'
import type { TerrainData } from '../../src/world/terrain/generate'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { forEachWildlifeMark, type WildlifeMark } from '../../src/world/wildlifeMarks'
import { SIGHT, TURN, T_ARROW, murmurFrame, newMurmurFrame, type MurmurPerson } from '../../src/world/murmur/score'

const home = { seed: 1094, x: 0, y: 60, z: 0 }
const options = { ground: (x: number, z: number) => 4 * Math.sin(x * 0.01) + 3 * Math.cos(z * 0.013), target: { x: 900, z: -400 } }

/** Two people driving, as every client would see them at `clock`. */
function room(clock: number): MurmurPerson[] {
  const turn = (id: number, yaw: number, x: number, z: number): MurmurPerson => ({
    id, x, y: 2, z, vx: -Math.sin(yaw) * 12, vy: 0, vz: -Math.cos(yaw) * 12,
    qx: 0, qy: Math.sin(yaw / 2), qz: 0, qw: Math.cos(yaw / 2),
    view: { yaw, pitch: 0.1 * Math.sin(clock * 0.2), scale: 0.7 + 0.3 * Math.cos(clock * 0.11) },
  })
  // Listed in a different order on purpose: the turn order must not depend on it.
  return [
    turn(7, 0.4 * Math.sin(clock * 0.3), 120 + 40 * Math.sin(clock * 0.05), -80),
    turn(3, 1.1, -60, 200 * Math.cos(clock * 0.02)),
  ]
}

it('gives a late, slow client the same finite frame as one there from the start', () => {
  const early = newMurmurFrame(), late = newMurmurFrame(), stray = newMurmurFrame()
  let compared = 0
  // Sixty steps a second from 90 s, across two changes of turn. The late client joins at
  // 107 s and steps twenty times a second; other calls are made in between, as a second
  // flock or a second world would.
  for (let i = 0; i <= 60 * 60; i++) {
    const clock = 90 + i / 60
    murmurFrame(home, clock, room(clock), options, early)
    murmurFrame({ ...home, seed: 5 }, clock * 1.7, room(clock * 0.3).reverse(), {}, stray)
    if (i % 3 !== 0 || clock < 107) continue
    murmurFrame(home, clock, room(clock).reverse(), options, late)
    expect(late).toEqual(early)
    const numbers = [late.turn, late.u, late.come, late.near, late.right, late.arrow, late.scale, ...late.centre, ...late.anchor,
      ...late.velocity, ...late.attitude, ...late.arrowAttitude, ...late.slow, ...late.flap]
    expect(numbers.every(Number.isFinite)).toBe(true)
    compared++
  }
  // Every third step from 107 s to 150 s.
  expect(compared).toBe(861)
})

it('uses the current visitor to choose a sea even on the first frame of a turn', () => {
  const first = newMurmurFrame()
  const people = room(0)
  const seas = new Map([[3, { x: 400, z: 120 }], [7, { x: -500, z: -300 }]])
  for (const t of [T_ARROW, TURN + T_ARROW]) {
    murmurFrame(home, t, people, { target: p => seas.get(p.id) ?? null }, first)
    const expected = murmurFrame(home, t, people, { target: seas.get(first.subject) }, newMurmurFrame())
    expect(first.arrow).toBe(1)
    expect(first.arrowAttitude).toEqual(expected.arrowAttitude)
  }
  expect(murmurFrame(home, T_ARROW, people, { target: () => null }, first).arrow).toBe(0)
})

it('keeps a wide wing level with the nose above both tips and the landing strut hidden', async () => {
  const material = new MeshBasicMaterial()
  const hull = new Mesh(new BoxGeometry(1, 1, 10), material)
  const wing = new Mesh(new BoxGeometry(10, .5, 1), material)
  wing.position.z = 2
  const strut = new Mesh(new BoxGeometry(.3, 1, .3), material)
  strut.position.set(0, -1, -3)
  hull.add(wing, strut)
  try {
    const shape = await sampleVehicleShape(hull, home.seed)
    const sight = new Vector3(...SIGHT).normalize()
    const right = new Vector3().crossVectors(sight, new Vector3(0, 1, 0)).normalize()
    const up = new Vector3().crossVectors(right, sight)
    const p = new Vector3(), points = shape!.points
    let left = 0, rightTip = 0, nose = 0, wingError = 0, deepest = 0
    for (let i = 0; i < points.length; i += 3) {
      p.fromArray(points, i)
      const x = p.dot(right), y = p.dot(up)
      // Outside the hull, only the wing can show. Convert back to the model's units.
      if (Math.abs(x) * 5 > .501) wingError = Math.max(wingError, Math.abs(y * 5 + wing.position.z))
      deepest = Math.max(deepest, p.dot(sight))
      left = Math.min(left, x)
      rightTip = Math.max(rightTip, x)
      nose = Math.max(nose, y)
    }
    expect(wingError).toBeLessThan(.501)
    expect(deepest).toBeLessThan(.001)
    expect(Math.min(-left, nose, rightTip)).toBeGreaterThan(.9)
  } finally {
    for (const mesh of [hull, wing, strut]) mesh.geometry.dispose()
    material.dispose()
  }
})

it('loads just one flock on Mars, tracks it in Search and on the map, and leaves nothing on departure', async () => {
  const scene = new Scene()
  const vehicle = {
    object: new Mesh(new BoxGeometry(2, 1, 4), new MeshBasicMaterial()),
    body: {
      translation: () => ({ x: 0, y: 1, z: 0 }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
      linvel: () => ({ x: 0, y: 0, z: -10 }),
    },
  }
  const terrain = (look: number) => ({
    seed: home.seed, size: 4096, cell: 4, settings: { look }, layout: { spawns: [{ x: 0, z: 0 }] },
  }) as TerrainData
  let data = terrain(0)
  const flock = mountMurmur({ scene, camera: { position: { x: 0, z: 0 } } } as Game, {
    light: { sunColor: new Color(), hemiSky: new Color(), lightDirection: new Vector3(0, 1, 0) },
    data: () => data, heightAt: () => 0, self: () => ({ id: 0, vehicle }), others: () => [],
  })
  const marks = () => {
    const entries: WildlifeMark[] = []
    forEachWildlifeMark(mark => { if (mark.kind === 'murmur') entries.push(mark) })
    return entries
  }
  const finds = () => creatureFinds(CREATURE_SOURCES, home, data.size).filter(f => f.live === 'murmur')
  try {
    expect([...flock.precompileMeshes!()]).toHaveLength(0)
    expect(scene.children).toHaveLength(0)
    data = terrain(LOOK_MARS)
    const [mesh] = [...flock.precompileMeshes!()]
    const buffers = ['murmur0', 'murmur1', 'murmur2', 'murmur3', 'wingPhase'].map(name =>
      (mesh as Mesh).geometry.getAttribute(name) as InstancedBufferAttribute)
    const versions = buffers.map(a => a.version)
    const seeded = buffers.map(a => a.array.slice())
    expect(seeded.every(values => values.some(x => x !== 0))).toBe(true)
    await flock.warmCpuDuringBatch!(async () => {})
    flock.renderUpdate!(1 / 60, 0)
    expect(buffers.map(a => a.version)).toEqual(versions)
    expect(buffers.every((a, i) => a.array.every((x, j) => x === seeded[i][j]))).toBe(true)
    expect(scene.children).toEqual([mesh])
    expect(mesh.visible).toBe(true)
    expect(marks()).toHaveLength(1)
    expect(finds()).toHaveLength(1)
    expect(finds()[0]).toMatchObject({ x: marks()[0].x, z: marks()[0].z, name: 'Murmur' })
    data = terrain(0)
    flock.renderUpdate!(1 / 60, 0)
    expect(scene.children).toHaveLength(0)
    expect(marks()).toHaveLength(0)
    expect(finds()).toHaveLength(0)
  } finally {
    flock.dispose!()
    vehicle.object.geometry.dispose()
    vehicle.object.material.dispose()
  }
})
