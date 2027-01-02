import { afterEach, expect, it } from 'vitest'
import { BoxGeometry, Mesh, Scene, Vector3, Vector4 } from 'three/webgpu'
import { GameAudio } from '../../src/audio'
import { HORN_HZ } from '../../src/audio/Cues'
import { djTime, pulse, roomSeconds } from '../../src/audio/geckoJam'
import { muted } from '../../src/audio/params'
import { ChimePart, chimeStage } from '../../src/audio/song/chimeStage'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { Choir } from '../../src/world/chime/choir'
import type { ChimeSite } from '../../src/world/chime/sites'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { ownPerson, setWorldPeople, setWorldVehicles, worldPeople, worldVehicles, type WorldPerson } from '../../src/world/people'
import { socialSteps } from '../../src/world/terrain/mireFlora/geckoDance'
import { geckoPalette, sculptGecko } from '../../src/world/terrain/mireFlora/geckoModel'
import { neutral } from '../../src/world/terrain/mireFlora/geckoPoses'
import type { Circle } from '../../src/world/terrain/mireFlora/geckoSites'
import { createTidalVenue } from '../../src/world/terrain/mireFlora/tidalVenue'
import { BOT_ID_BASE } from '../../shared/protocol'
import { harpWorld } from './harpWorld'

// The bugs this file would catch (#2056): two friends who see one animal step aside in different
// directions, because each game lists its own player first; and a horn answered for somebody else.

afterEach(() => {
  setWorldPeople(() => []); setWorldVehicles(() => [])
  chimeStage.part = undefined
  muted.value = muted.def.default
})

/** The lists as main.ts makes them on the screen of `me`: own player first, one object for each place. */
function screen(me: number, room: readonly WorldPerson[]) {
  const kept: WorldPerson[] = []
  return () => {
    const order = [...room].sort((a, b) => Number(b.id === me) - Number(a.id === me))
    kept.length = order.length
    for (const [i, one] of order.entries()) Object.assign(kept[i] ??= { ...one }, one)
    return kept
  }
}

it('lists the same people and vehicles in the same order on every screen, and still knows whose screen it is', () => {
  const people = [9, 3, 12].map(id => ({ id, x: id, y: 0, z: -id }))
  const bots = [1, 0].map(i => ({ id: BOT_ID_BASE + i, x: 100 + i, y: 0, z: 0 }))
  for (const me of [3, 9, 12]) {
    setWorldPeople(screen(me, people)); setWorldVehicles(screen(me, [...people, ...bots]))
    expect(worldPeople().map(p => [p.id, p.x])).toEqual([[3, 3], [9, 9], [12, 12]])
    expect(worldVehicles().map(p => [p.id, p.x])).toEqual([[3, 3], [9, 9], [12, 12], [BOT_ID_BASE, 100], [BOT_ID_BASE + 1, 101]])
    expect(ownPerson()!.id).toBe(me)
  }
})

it('keeps one entry for one car from call to call, also when somebody asks again in the middle of a loop', () => {
  const room = [9, 3, 12].map(id => ({ id, x: id, y: 0, z: 0 }))
  setWorldVehicles(screen(9, room))
  const list = worldVehicles(), before = [...list], met: number[] = []
  for (const car of list) { met.push(car.id); worldVehicles() }
  expect(met).toEqual([3, 9, 12])
  room[0].x = 50
  expect(worldVehicles()).toBe(list)
  for (const [i, car] of list.entries()) expect(car).toBe(before[i])
  expect(before[1]).toMatchObject({ id: 9, x: 50 })
  // And nobody who left stays in it.
  setWorldVehicles(screen(9, room.slice(0, 2)))
  expect(worldVehicles().map(car => car.id)).toEqual([3, 9])
})

it('takes the dew carriers round two parked cars the same way on both screens', () => {
  const site = { x: 10, z: 0, dx: 1, dz: 0 }, ground = (x: number) => 3 - .16 * (x - 10)
  // One on the crest, one beside the file on the slope: each pushes it another way, and nearer to the other.
  const room = [{ id: 7, x: 10.5, z: 1.5 }, { id: 2, x: 15, z: 4 }].map(car => ({ ...car, y: ground(car.x) + 1, radius: 2 }))
  const walk = (me: number) => {
    setWorldVehicles(screen(me, room))
    const file = walkingLine(site, 263, 1024, ground), places: number[][] = []
    for (let since = -120; since < 90; since += .1) {
      file.update(since + 400, { since, rate: 1, hour: since / 30 }, since === -120 ? -1 : .1, worldVehicles())
      for (const { x, z } of file.line) places.push([x, z])
    }
    return places
  }
  const [a, b] = [walk(7), walk(2)]
  console.log('[dew carriers] furthest apart, m', Math.max(...a.map(([x, z], i) => Math.hypot(x - b[i][0], z - b[i][1]))))
  expect(b).toEqual(a)
})

it('brings the harp player past or up to two parked cars the same way on both screens', () => {
  const { data, plans, sampler } = harpWorld(526290), { harp } = plans, group = plans.yetiPlan.groups[0]
  const { index, x, z, out } = harp!.player!, { path } = out, end = path.n - 1
  const leaves = group.members[index].legs.find(l => l.path === path)!.start - group.phase + group.cycle
  const walk = (me: number, room: readonly WorldPerson[]) => {
    setWorldVehicles(screen(me, room)); setWorldPeople(screen(me, room))
    const family = new Residents(plans, sampler, data.size), places: number[][] = []
    try {
      for (let t = leaves - 2; t < leaves + out.pre + out.move + out.post + 6; t += .05) {
        family.watch(worldVehicles(), t, .05)
        for (const one of family.yeti) family.advance(one, t, t, worldPeople(), worldVehicles())
        const { pose } = family.yeti[index]
        places.push([pose.x, pose.z])
      }
    } finally { family.dispose() }
    return places
  }
  let held = 0
  const apart: string[] = []
  // On either side of its way, so many metres before its mark, level with each other or not.
  for (const back of [0, 2, 4]) for (const side of [1.6, 2.3, 3]) for (const ahead of [0, .5]) {
    let k = end
    while (k > 1 && Math.hypot(path.x[k] - x, path.z[k] - z) < back) k--
    let j = k
    while (j > 0 && Math.hypot(path.x[k] - path.x[j], path.z[k] - path.z[j]) < .5) j--
    const d = Math.hypot(path.x[k] - path.x[j], path.z[k] - path.z[j])
    const dx = (path.x[k] - path.x[j]) / d, dz = (path.z[k] - path.z[j]) / d
    const room = [[7, side, 0], [2, -side, ahead]].map(([id, across, on]) =>
      ({ id, x: path.x[k] - dz * across + dx * on, y: harp!.y + 1, z: path.z[k] + dx * across + dz * on, radius: 2.2 }))
    const a = walk(7, room), b = walk(2, room), last = a.at(-1)!
    if (Math.hypot(last[0] - x, last[1] - z) > 1) held++
    const gap = Math.max(...a.map(([px, pz], i) => Math.hypot(px - b[i][0], pz - b[i][1])))
    apart.push(`${back}/${side}/${ahead}: ${gap.toFixed(4)}`)
    expect.soft(gap, `cars ${back} m before the mark, ${side} m to either side, one ${ahead} m on`).toBe(0)
  }
  console.log('[harp player] furthest apart, m', apart.join(', '), '; held up', held)
  expect(held, 'no car was in its way, so this proves nothing').toBeGreaterThan(0)
}, 60_000)

// In both rooms the player who honks is not the one with the lowest number.
it('answers your own horn from where you are at the Chime, whatever your number in the room', () => {
  muted.value = true // Nobody needs to hear it for the choir to answer.
  const court = { x: 40, y: 2, z: 40 }, room = [{ id: 9, ...court }, { id: 3, x: 400, y: 2, z: 400 }]
  const honk = (me: number) => {
    setWorldPeople(screen(me, room))
    const choir = new Choir({ ...court, sanctuary: { choir: [] } } as unknown as ChimeSite, 2048, 1, 0)
    chimeStage.part = new ChimePart(1, 0, choir)
    const audio: GameAudio = Object.assign(Object.create(GameAudio.prototype), { paused: false })
    audio.hornDown()
    return choir.pitches
  }
  expect(honk(9)).toEqual([HORN_HZ * .5, HORN_HZ * 1.25, HORN_HZ * 1.5])
  // The friend is far off: their horn is not answered here for the one who stands in the court.
  expect(honk(3)).not.toEqual(honk(9))
})

it('has the geckos at the venue answer your own horn, whatever your number in the room', async () => {
  const scene = new Scene(), rock = new Mesh(new BoxGeometry(30, 12, 34).translate(0, 3, 0))
  const site = { x: 0, y: 1, z: 0, kind: 'cave', ground: (_: number, z: number) => z < 9 ? 1 : -1,
    tidal: { centreX: 0, centreZ: 0, dirX: 0, dirZ: -1, tidalHall: { floorY: .875, sea: 0 } } } as Circle
  let warmed = () => {}
  const game = { scene, input: { state: { x: 0, w: 0 } }, warmHiddenMeshes(_: Mesh[], done: () => void) { warmed = done; return () => {} } } as unknown as Game
  const palette = geckoPalette(true), batch = new FaunaBatch()
  const cast = Array.from({ length: 18 }, () => {
    const body = drain(batch.alikeSteps(sculptGecko, () => sculptGecko({ mobile: true, batch, palette, random: () => .5 })))
    Object.assign(body.root.userData, { dye: new Vector3(), voice: new Vector4() })
    return body
  })
  const venue = createTidalVenue(site, game, { watchInterior(_, fit) { fit(rock); return () => {} } }, 1, socialSteps())
  try {
    await venue.cover(async () => {})
    warmed()
    expect(venue.ready).toBe(true)
    const centre = new Vector3(0, 1, 0), away = new Vector3(100, 1, 0), t = roomSeconds(89)
    /** How every gecko holds its head half a second after `me` came in from far off and did or did not honk. */
    const crowd = (me: number, honks: boolean) => {
      const play = (now: number, target: Vector3, honked: boolean) => {
        setWorldPeople(screen(me, [9, 3].map(id => ({ id, x: 0, y: 1, z: 0, honked: id === me ? honked : undefined }))))
        venue.beforeFrame()
        venue.play(1 / 60, centre, target, 4, 1, djTime(now), pulse(now, false), now, cast.length, () => {}, (i, m) => {
          const body = cast[i]
          neutral(body)
          m.decompose(body.root.position, body.root.quaternion, body.root.scale)
          return body
        })
      }
      play(t - 1, away, false); play(t, centre, honks); play(t + .5, centre, false)
      return cast.map(({ neck: { rotation: r } }) => [r.x, r.y, r.z])
    }
    const quiet = crowd(9, false), answered = crowd(9, true)
    expect(answered).not.toEqual(quiet)
    expect(crowd(3, false)).toEqual(quiet)
    expect(crowd(3, true)).toEqual(answered)
  } finally {
    venue.dispose(); batch.dispose(); palette.dispose()
    rock.geometry.dispose()
    for (const material of [rock.material].flat()) material.dispose()
  }
})
