/**
 * The grabbed player's ways out of someone else's cord (Bungee.ts, the Foreman, 19 November
 * 2026). Bugs caught: no way to break free but out-driving the cord; a single tap of brake
 * cutting it by accident; their own Grapple press launching instead of cutting.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Bungee } from '../../src/gear/bungee/Bungee'

beforeAll(initPhysics)
afterEach(() => { params.set('bungee.allowed', false); vi.unstubAllGlobals() })

function setup(inHand = false, offered = true) {
  vi.stubGlobal('window', { performance })
  const world = createWorld(0)
  const make = (z: number) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, z))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    return { body, object: new THREE.Group() } as unknown as Vehicle
  }
  const me = make(0), grappler = make(-10)
  const input = { fire: false, brakes: false }
  const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), time: 0, input: { state: input, suspended: false } } as unknown as Game
  const asked: number[] = []
  const bungee = new Bungee(game, {
    self: () => 1, vehicleOf: id => id === 1 ? me : id === 1000 ? grappler : undefined,
    idOfBody: h => h === me.body.handle ? 1 : h === grappler.body.handle ? 1000 : null,
    owns: id => id === 1, lagOf: () => 0, wrapSize: () => 0, now: () => game.time, inHand: () => inHand,
    unhook: owner => asked.push(owner), mayUnhook: () => offered,
  }, new EventTarget() as unknown as Window)
  // Bot 1000's cord, tied to us, as the room relays it.
  bungee.applyRemote(1000, { s: 'on', to: 1, r: 12 })
  const step = (n = 1) => { for (let i = 0; i < n; i++) { game.time += 0.02; bungee.fixedUpdate(0.02); world.step() } }
  return { bungee, input, asked, step, close: () => { bungee.dispose(); world.free() } }
}

describe('breaking free of a cord on you', () => {
  it('a double tap of brake asks the cord\'s owner to let go; a single tap does not', () => {
    params.set('bungee.allowed', true)
    const s = setup()
    try {
      expect(s.bungee.hookedBy()).toEqual([1000])
      s.input.brakes = true; s.step(); s.input.brakes = false; s.step(30)
      expect(s.asked).toEqual([])
      s.input.brakes = true; s.step(); s.input.brakes = false; s.step(3); s.input.brakes = true; s.step()
      expect(s.asked).toEqual([1000])
    } finally { s.close() }
  })
  // An owner resends an attached cord every two seconds. Bug caught: the room's 'off' never
  // comes (it slept, or a resend crossed it) and we stay tied to a vehicle nobody is driving (#986).
  it('is over on its own once its owner has stopped refreshing it, and not while they refresh it', () => {
    params.set('bungee.allowed', true)
    const s = setup()
    try {
      for (let i = 0; i < 8; i++) { s.step(100); s.bungee.applyRemote(1000, { s: 'on', to: 1, r: 12 }) }
      expect(s.bungee.hookedBy()).toEqual([1000])
      s.step(500)
      expect(s.bungee.hookedBy()).toEqual([])
    } finally { s.close() }
  })
  it('offers nothing where breaking free is not offered (the games)', () => {
    params.set('bungee.allowed', true)
    const s = setup(false, false)
    try {
      s.input.brakes = true; s.step(); s.input.brakes = false; s.step(3); s.input.brakes = true; s.step()
      expect(s.asked).toEqual([])
    } finally { s.close() }
  })
  it('the first press of your own Grapple cuts their cord instead of launching yours', () => {
    params.set('bungee.allowed', true)
    const s = setup(true)
    try {
      s.input.fire = true; s.step()
      expect(s.asked).toEqual([1000])
      expect(s.bungee.mine).toBeUndefined()
    } finally { s.close() }
  })

  // A held button is intent (src/gear/heldFire.ts), but not this one: the press was spent on
  // asking to be let go. Bug caught: the hook flying off on its own once their cord goes.
  it('holding on after asking to be let go launches nothing, even once their cord has gone', () => {
    params.set('bungee.allowed', true)
    const s = setup(true)
    try {
      s.input.fire = true; s.step()
      expect(s.asked).toEqual([1000])
      s.bungee.applyRemote(1000, { s: 'off' })
      s.step(30)
      expect(s.bungee.mine).toBeUndefined()
      // A new press does.
      s.input.fire = false; s.step(); s.input.fire = true; s.step()
      expect(s.bungee.mine).toBeDefined()
    } finally { s.close() }
  })

  it('pays out with X only and clears held input when Chat opens', () => {
    params.set('bungee.allowed', true)
    vi.stubGlobal('window', { performance })
    const world = createWorld(0)
    const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(50, 1, 50), ground)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    const me = { body, object: new THREE.Group() } as unknown as Vehicle
    const clearListeners = new Set<() => void>()
    const inputObj = {
      state: { fire: false, brakes: false },
      suspended: false,
      typing: false,
      onClear(fn: () => void) { clearListeners.add(fn); return () => clearListeners.delete(fn) },
    }
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), time: 0, input: inputObj } as unknown as Game
    const target = new EventTarget() as unknown as Window
    const bungee = new Bungee(game, {
      self: () => 1, vehicleOf: id => id === 1 ? me : undefined,
      idOfBody: h => h === body.handle ? 1 : null,
      owns: id => id === 1, lagOf: () => 0, wrapSize: () => 0, now: () => game.time, inHand: () => true,
    }, target)

    const step = (n = 1) => { for (let i = 0; i < n; i++) { game.time += 0.02; bungee.fixedUpdate(0.02); world.step() } }
    try {
      expect(bungee.launch([0, -1, 0])).toBe(true)
      step(30)
      expect(bungee.attached).toBe(true)

      const initial = bungee.cordLength
      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyV' }))
      step(5)
      expect(bungee.cordLength).toBeCloseTo(initial, 4)
      target.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyV' }))

      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyX' }))
      step(5)
      const beforeChatLen = bungee.cordLength
      expect(beforeChatLen).toBeGreaterThan(initial)
      inputObj.typing = true
      for (const fn of clearListeners) fn()
      step(15)
      expect(bungee.cordLength).toBeCloseTo(beforeChatLen, 4)

      // KeyG and Ctrl+G while typing must not release the attached cord.
      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyG', repeat: false }))
      expect(bungee.attached).toBe(true)

      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyX' }))
      inputObj.typing = false
      step(5)
      expect(bungee.cordLength).toBeCloseTo(beforeChatLen, 4)

      // After leaving Chat, Ctrl+G still does not release; plain KeyG does.
      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyG', ctrlKey: true, repeat: false }))
      expect(bungee.attached).toBe(true)
      target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyG', repeat: false }))
      expect(bungee.attached).toBe(false)
    } finally {
      bungee.dispose()
      expect(clearListeners.size).toBe(0)
      world.free()
    }
  })
})
