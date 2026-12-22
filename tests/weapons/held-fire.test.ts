/**
 * A held fire button as intent (the owner, 19 November 2026): holding fire through a gear's
 * cooldown starts its charge or shot the moment it is ready. Bugs these catch: a press during
 * the cooldown still lost (click again); a charge starting under a button let go before the
 * cooldown ended; a gear firing after the player has left it, or a charge carried across a
 * switch; a cancelled charge starting again under the same hold.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { BigRed } from '../../src/weapons/BigRed'
import { bigRedCharge, bigRedCooldown } from '../../src/weapons/bigRedParams'
import { HeldFire } from '../../src/weapons/heldFire'

beforeAll(initPhysics)
afterEach(() => { params.set('bigRed.allowed', false); vi.unstubAllGlobals() })

const DT = 1 / 60

describe('HeldFire', () => {
  it('holds from a press made with the gear in hand until it is let go', () => {
    const t = new HeldFire()
    expect(t.step(true, true).pressed).toBe(true)
    expect(t.held).toBe(true)
    t.step(true, true); expect(t.held).toBe(true)
    expect(t.step(false, true).released).toBe(true)
    expect(t.held).toBe(false)
  })
  it('ends when the gear leaves the hand, and holds again when it comes back with the button down', () => {
    const t = new HeldFire()
    t.step(true, true)
    expect(t.step(true, false).released).toBe(true)
    expect(t.held).toBe(false)
    expect(t.step(true, true).pressed).toBe(true)
  })
  it('a gear that comes into hand with the button already down holds (fire as soon as you can)', () => {
    const t = new HeldFire()
    t.step(true, false)
    expect(t.step(true, true).pressed).toBe(true)
  })
  it('clear() ends it until a new press', () => {
    const t = new HeldFire()
    t.step(true, true); t.clear()
    t.step(true, true); expect(t.held).toBe(false)
    t.step(false, true); t.step(true, true); expect(t.held).toBe(true)
  })
})

describe('Plasma Thunder held through its cooldown', () => {
  function setup() {
    params.set('bigRed.allowed', true)
    const world = createWorld(0)
    world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, input: { state: { fire: false } } } as unknown as Game
    world.step()
    let inHand = true
    const fired: number[][] = []
    const red = new BigRed(game, { body: () => body, object: () => ({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }) as THREE.Object3D, inHand: () => inHand, fire: d => fired.push(d) })
    const tick = (n = 1) => { for (let i = 0; i < n; i++) { game.time += DT; red.fixedUpdate(DT) } }
    const hold = (on: boolean) => { (game.input.state as { fire: boolean }).fire = on }
    // Charge fully and send one, so the cooldown runs.
    const sendOne = () => {
      hold(true); tick(Math.ceil(bigRedCharge.value / DT) + 2)
      expect(red.ready).toBe(true)
      hold(false); tick()
      expect(red.stats.sent).toBeGreaterThan(0)
    }
    return { game, red, fired, tick, hold, sendOne, setHand: (v: boolean) => { inHand = v }, close: () => { red.dispose(); world.free() } }
  }

  it('starts the charge on the first tick the cooldown is over', () => {
    const s = setup()
    try {
      s.sendOne()
      const readyAt = s.game.time + bigRedCooldown.value
      // Pressed during the cooldown and held: nothing yet.
      s.hold(true)
      while (s.game.time + DT < readyAt - 1e-9) { s.tick(); expect(s.red.charge).toBe(-1) }
      // The first tick at or past the end of the cooldown starts it, as a press then would.
      s.tick(); if (s.game.time < readyAt) s.tick()
      expect(s.red.charge).toBeGreaterThanOrEqual(0)
      // Held on, it charges, and the release sends it: a second shot from one press.
      s.tick(Math.ceil(bigRedCharge.value / DT) + 2)
      s.hold(false); s.tick()
      expect(s.red.stats.sent).toBe(2)
    } finally { s.close() }
  })

  it('starts nothing if the button is let go before the cooldown ends', () => {
    const s = setup()
    try {
      s.sendOne()
      s.hold(true); s.tick(5)
      s.hold(false)
      s.tick(Math.ceil(bigRedCooldown.value / DT) + 10)
      expect(s.red.charge).toBe(-1)
      expect(s.red.stats).toEqual({ sent: 1, fizzled: 0 })
    } finally { s.close() }
  })

  it('never charges while out of hand, carries no half-built charge across, and charges when back and ready', () => {
    const s = setup()
    try {
      // Half a charge, then the gear leaves the hand with the button still down: it is let go
      // there (a fizzle, as always), not kept.
      s.hold(true); s.tick(3)
      expect(s.red.charge).toBeGreaterThan(0)
      s.setHand(false); s.tick()
      expect(s.red.charge).toBe(-1)
      // Out of hand, held through the pause: nothing.
      s.tick(Math.ceil(bigRedCooldown.value / DT) + 10)
      expect(s.red.charge).toBe(-1)
      // Back in hand, button still down and ready: it charges from nothing, at once.
      s.setHand(true); s.tick()
      expect(s.red.charge).toBeGreaterThanOrEqual(0)
      expect(s.red.charge).toBeLessThan(0.2)
    } finally { s.close() }
  })

  it('a gear coming into hand during its cooldown with the button held charges when ready', () => {
    const s = setup()
    try {
      s.sendOne()
      const readyAt = s.game.time + bigRedCooldown.value
      s.setHand(false); s.hold(true); s.tick(3)
      s.setHand(true)
      while (s.game.time + DT < readyAt - 1e-9) { s.tick(); expect(s.red.charge).toBe(-1) }
      s.tick(); if (s.game.time < readyAt) s.tick()
      expect(s.red.charge).toBeGreaterThanOrEqual(0)
    } finally { s.close() }
  })

  it('a cancelled charge does not start again under a button still held', () => {
    const s = setup()
    try {
      s.hold(true); s.tick(3)
      expect(s.red.charge).toBeGreaterThan(0)
      s.red.cancel()
      s.tick(Math.ceil(bigRedCooldown.value / DT) + 10)
      expect(s.red.charge).toBe(-1)
    } finally { s.close() }
  })

  it('switching away from Plasma Thunder at full charge fizzles without firing', () => {
    const s = setup()
    try {
      s.hold(true)
      s.tick(Math.ceil(bigRedCharge.value / DT) + 2)
      expect(s.red.ready).toBe(true)
      s.setHand(false)
      s.tick()
      expect(s.red.charge).toBe(-1)
      expect(s.red.stats).toEqual({ sent: 0, fizzled: 1 })
      expect(s.fired).toHaveLength(0)
    } finally { s.close() }
  })

  it('suspending input at full charge cancels without firing and immediately releases charge visuals', () => {
    const s = setup()
    try {
      s.hold(true)
      s.tick(Math.ceil(bigRedCharge.value / DT) + 2)
      expect(s.red.ready).toBe(true)
      ;(s.game as unknown as { renderer: { toneMappingExposure: number } }).renderer = { toneMappingExposure: 1 }
      s.red.update()
      const internal = s.red as unknown as { slot: unknown; glow: THREE.Mesh; motes: { mesh: THREE.Mesh } }
      expect(internal.slot !== null || internal.glow.visible).toBe(true)

      ;(s.game.input as unknown as { suspended: boolean }).suspended = true
      s.tick()
      expect(s.red.charge).toBe(-1)
      expect(s.red.stats).toEqual({ sent: 0, fizzled: 0 })
      expect(s.fired).toHaveLength(0)
      expect(internal.slot).toBeNull()
      expect(internal.glow.visible).toBe(false)
      expect(internal.motes.mesh.visible).toBe(false)

      // Resuming while the button is still down does not fire or restart until released and pressed again.
      ;(s.game.input as unknown as { suspended: boolean }).suspended = false
      s.tick(5)
      expect(s.red.charge).toBe(-1)
      expect(s.fired).toHaveLength(0)
    } finally { s.close() }
  })

  it('synchronously cancels and drops charge visuals on input.onClear (Pause, Chat, blur) and unsubscribes on dispose', () => {
    params.set('bigRed.allowed', true)
    const world = createWorld(0)
    world.createCollider(RAPIER.ColliderDesc.cuboid(500, 0.5, 500).setTranslation(0, -0.5, 0))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const clearListeners = new Set<() => void>()
    const game = {
      world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0,
      renderer: { toneMappingExposure: 1 },
      input: {
        state: { fire: false },
        onClear(fn: () => void) { clearListeners.add(fn); return () => clearListeners.delete(fn) },
      },
    } as unknown as Game
    world.step()
    const fired: number[][] = []
    const red = new BigRed(game, {
      body: () => body,
      object: () => ({ position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }) as THREE.Object3D,
      inHand: () => true,
      fire: d => fired.push(d),
    })
    try {
      ;(game.input.state as { fire: boolean }).fire = true
      for (let i = 0; i < Math.ceil(bigRedCharge.value / DT) + 2; i++) { game.time += DT; red.fixedUpdate(DT) }
      expect(red.ready).toBe(true)
      red.update()
      const internal = red as unknown as { slot: unknown; glow: THREE.Mesh; motes: { mesh: THREE.Mesh } }
      expect(internal.slot !== null || internal.glow.visible).toBe(true)

      // Simulate Pause or Chat synchronous input clear before the loop stops.
      for (const fn of clearListeners) fn()
      ;(game.input.state as { fire: boolean }).fire = false
      expect(red.charge).toBe(-1)
      expect(internal.slot).toBeNull()
      expect(internal.glow.visible).toBe(false)
      expect(internal.motes.mesh.visible).toBe(false)

      // Resuming after Pause must not fire the cancelled charge.
      game.time += DT
      red.fixedUpdate(DT)
      expect(red.stats).toEqual({ sent: 0, fizzled: 0 })
      expect(fired).toHaveLength(0)
    } finally {
      red.dispose()
      expect(clearListeners.size).toBe(0)
      world.free()
    }
  })
})
