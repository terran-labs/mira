// Tier 2 drawn with tier 3's materials once tier 3 has been asked for (src/vehicles/skins/showroom.ts
// programTier). Its own file: the choice is remembered for the session, which here is this module.
// Bugs it catches: a phone that never reaches tier 3 compiling the flake code; a remote vehicle
// or a step down to a tier 2 level building a second set of every vehicle shader beside tier 3's;
// a remote vehicle or a tier 2 level drawing flakes; a parked bot from before the rise to tier 3
// standing in, at the entry, for a new bot that wears other shaders (#1217).
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { applyShowroom, setRole, showroomFlakesOn, showroomShare } from '../../src/vehicles/skins/showroom'

const box = () => new T.BoxGeometry(1, 1, 1)
const std = (name: string, color = 0x336699) => { const m = new T.MeshStandardMaterial({ color }); m.name = name; return m }
const vehicle = () => {
  const owner = new T.Group(), root = new T.Group(); owner.add(root)
  let detail: (distance: number, remote: boolean, level: number) => void = () => {}
  owner.userData.registerVehicleDetail = (fn: typeof detail) => { detail = fn; return () => {} }
  const body = new T.Mesh(box(), setRole(std('Body'), 'paint')); root.add(body)
  const dispose = applyShowroom(root, Object.assign(() => {}, { decorationId: 'flake-tier' }))
  return { body, dispose, at: (distance: number, remote: boolean) => detail(distance, remote, 3) }
}
afterEach(() => params.set(vehicleShading.def.id, 3))

describe('tier 2 drawn with tier 3 materials once tier 3 is in play', () => {
  it('keeps tier 2 lean until tier 3 is asked for, then shares tier 3 with flakes off', () => {
    // A session at tier 2 only (a phone below Ultra): tier 2's own material, no flake code.
    params.set(vehicleShading.def.id, 2)
    const phone = vehicle()
    phone.at(5, false)
    const lean = phone.body.material as T.Material
    // A bot parked from that time: out of the scene, still told of every change of level.
    const parked = vehicle()
    parked.at(10, true)
    expect(parked.body.material).toBe(lean)
    const users = showroomShare.users
    expect(lean.name).toBe('Body showroom 2')
    expect(showroomFlakesOn(phone.body)).toBe(0)

    // Tier 3 asked for: the player wears tier 3 with flakes.
    params.set(vehicleShading.def.id, 3)
    const player = vehicle()
    player.at(0, false)
    const full = player.body.material as T.Material
    expect(full.name).toBe('Body showroom 3')
    expect(showroomFlakesOn(player.body)).toBe(1)
    // The parked bot has moved to them too, and let go of the old set: what is drawn on it is what a new bot wears.
    expect(parked.body.material).toBe(full)
    expect(showroomFlakesOn(parked.body)).toBe(0)
    // The phone's tier 3 set and the player's are new; the parked bot holds one set as before.
    expect(showroomShare.users).toBe(users + 2)

    // A remote vehicle close by wears tier 2: the very same material, its flakes off.
    const bot = vehicle()
    bot.at(10, true)
    expect(bot.body.material).toBe(full)
    expect(showroomFlakesOn(bot.body)).toBe(0)
    expect(showroomFlakesOn(player.body)).toBe(1)

    // A step down to a tier 2 level, which can come in play: the player keeps the material, without
    // flakes. The set another player's vehicle built before tier 3 was asked for stays as it was.
    params.set(vehicleShading.def.id, 2)
    expect(player.body.material).toBe(full)
    expect(showroomFlakesOn(player.body)).toBe(0)
    expect(phone.body.material).toBe(lean)
    params.set(vehicleShading.def.id, 3)
    expect(showroomFlakesOn(player.body)).toBe(1)
    expect(showroomFlakesOn(bot.body)).toBe(0)

    phone.dispose(); player.dispose(); bot.dispose(); parked.dispose()
  })
})
