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
import { grovePassage } from '../../src/world/creatures/alpineBig/grovePassage'
import { meadowPassage } from '../../src/world/creatures/alpineBig/passage'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { legOn, turnOnSpot, type CreatureGroup, type CreaturePath } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { MULE_DEER } from '../../src/world/creatures/worldFauna/species'
import { ownPerson, setWorldPeople, setWorldVehicles, worldPeople, worldVehicles, type WorldPerson } from '../../src/world/people'
import { socialSteps } from '../../src/world/terrain/mireFlora/geckoDance'
import { geckoPalette, sculptGecko } from '../../src/world/terrain/mireFlora/geckoModel'
import { neutral } from '../../src/world/terrain/mireFlora/geckoPoses'
import type { Circle } from '../../src/world/terrain/mireFlora/geckoSites'
import { createTidalVenue } from '../../src/world/terrain/mireFlora/tidalVenue'
import type { CreatureEvent } from '../../shared/creatureEvents'
import { BOT_ID_BASE } from '../../shared/protocol'

// The bugs this file would catch (#2056): two friends who see one animal step aside in different
// directions, because each game lists its own player first; a horn answered for somebody else; and a
// herd that jumps because every game left the asking to a friend whose tab is hidden.

afterEach(() => {
  setWorldPeople(() => []); setWorldVehicles(() => [])
  setCreatureRoom(undefined); resetCreatureEvents()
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

/** Two animals that walk down a straight trail of 32 m on flat ground and back, side by side. */
function pair(): CreatureGroup {
  const species = { ...MULE_DEER, radius: 1.74, shore: undefined }, pace = 1.12
  const line = (a: number, b: number, z: number): CreaturePath => {
    const n = 401, along = (f: (i: number) => number) => Float64Array.from({ length: n }, (_, i) => f(i))
    return { n, ds: 32 / (n - 1), length: 32, x: along(i => a + (b - a) * i / (n - 1)), z: along(() => z),
      hx: along(() => Math.sign(b - a)), hz: along(() => 0), u: new Float64Array(n) }
  }
  const members = [0, 1].map(i => {
    const spec = { species, scale: 1, lag: 0, side: 0 }, z = i * 5
    const out = legOn(line(0, 32, z), species.walk, 1, pace, 1), back = legOn(line(32, 0, z), species.walk, 1, pace, 0)
    out.start = 45 + i * 3.6; back.start = 108 - i * 3.6
    for (const [leg, x, hx, at] of [[out, 0, 1, 0], [back, 32, -1, 1]] as const) {
      const turn = leg.turn = turnOnSpot(spec, x, z, -hx, 0, hx, 0, at)
      if (turn) turn.start = leg.start - turn.pre - turn.move - turn.post - .1
    }
    return { spec, legs: [out, back], x: 0, z, hx: -1, hz: 0, seed: i }
  })
  return { id: 1, members, cycle: 144, phase: 0,
    stops: [{ x: 0, z: 0, activity: 'graze' }, { x: 32, z: 0, activity: 'drink' }] }
}

it('walks the elk on without a jump when a friend with a hidden tab stands near the trail you blocked', () => {
  const group = pair(), ground = () => 0, hz = 30, sent: CreatureEvent[] = [], asked: number[] = []
  const car = (id: number, x: number, z: number) => ({ id, x, y: .65, z, hull: 2.1, vx: 0, vz: 0 })
  // The friend has the lower number and stands beside the trail. Only this game, for number 9, is running.
  const friend = car(3, 4, 14), own = car(9, 15, 0)
  setCreatureRoom({ active: () => true, speaksFor: id => id === own.id, send: e => { sent.push(e) } })
  const herd = meadowPassage(group, ground, 1024), pose = newCreaturePose(MULE_DEER.legs.length)
  const last: number[][] = []
  let step = 0
  for (let k = 40 * hz; k < group.cycle * hz; k++) {
    const t = k / hz
    for (const e of sent.splice(0)) { asked.push(e.who); herd.accept(e) }
    setWorldVehicles(screen(own.id, t >= 50 && t < 60 ? [own, friend] : [friend]))
    const route = herd.advance(t, t, worldVehicles()) ?? { groups: [group] }
    for (const i of group.members.keys()) {
      creaturePose(route, 0, i, t, ground, pose)
      if (last[i]) step = Math.max(step, Math.hypot(pose.x - last[i][0], pose.z - last[i][1]))
      last[i] = [pose.x, pose.z]
    }
  }
  expect(asked).toEqual([9, 9])
  // Twice what the faster of them walks in one frame. The jump was five metres.
  expect(step).toBeLessThan(2 * group.members[0].legs[0].speed / hz)
})

it('has the bears ask through your car when a friend with a hidden tab blocks them as well', () => {
  const asked: number[] = []
  setCreatureRoom({ active: () => true, speaksFor: id => id === 9, send: e => { asked.push(e.who) } })
  setWorldVehicles(screen(9, [9, 3].map(id => ({ id, x: 0, y: .65, z: id === 9 ? 1 : -1, hull: 2.1, vx: 0, vz: 0 }))))
  const family = grovePassage(pair(), () => 0, 1024)
  family.advance(20, [])
  family.advance(20.1, worldVehicles())
  expect(asked).toEqual([9])
})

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
