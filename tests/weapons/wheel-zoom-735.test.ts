/**
 * The wheel zooms the camera while a grapple cord is out (#735).
 *
 * The bug this catches: with the Grapple in hand and its cord attached, the mouse wheel (and a
 * trackpad scroll or pinch, which browsers deliver as wheel events) changed the cord's length and
 * never reached the camera. The owner: "Scrollwheel should continue to zoom camera when grapple is
 * connected. Stop having the scrollwheel set the grapple length". The camera zooms from a wheel
 * listener on the canvas (src/core/ChaseCamera.ts); the Bungee's own window listeners run first,
 * in the capture phase, so this routes a wheel event the way a browser would: the window's capture
 * listeners, then the canvas, unless one stopped it.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Bungee } from '../../src/weapons/bungee/Bungee'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

type Listener = (e: unknown) => void

/** A window and a canvas that keep their listeners, and a browser's wheel routing between them. */
function page() {
  const windowListeners: { type: string; fn: Listener; capture: boolean }[] = []
  const canvasListeners: { type: string; fn: Listener }[] = []
  const win = {
    addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }) {
      windowListeners.push({ type, fn, capture: typeof options === 'boolean' ? options : Boolean(options?.capture) })
    },
    removeEventListener() {},
  } as unknown as Window
  const canvas = { addEventListener(type: string, fn: Listener) { canvasListeners.push({ type, fn }) } }
  const wheel = (deltaY: number, ctrlKey = false) => {
    let stopped = false, prevented = false
    const event = { type: 'wheel', target: canvas, deltaY, deltaMode: 0, ctrlKey, stopPropagation() { stopped = true }, preventDefault() { prevented = true } }
    for (const l of windowListeners) if (l.type === 'wheel' && l.capture && !stopped) l.fn(event)
    const reachedCanvas = !stopped
    if (reachedCanvas) for (const l of canvasListeners) if (l.type === 'wheel') l.fn(event)
    for (const l of windowListeners) if (l.type === 'wheel' && !l.capture && !stopped) l.fn(event)
    return { reachedCanvas, prevented }
  }
  return { win, canvas, wheel }
}

describe('the wheel zooms the camera with a grapple cord attached (#735)', () => {
  it.each([['a mouse wheel', false], ['a trackpad pinch', true]] as const)('%s changes the camera distance and not the cord length', (_name, ctrlKey) => {
    const { win, canvas, wheel } = page()
    const world = createWorld(0)
    const make = (z: number) => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, z))
      world.createCollider(RAPIER.ColliderDesc.ball(1), body)
      const object = new THREE.Group()
      object.position.set(0, 5, z)
      return { body, object }
    }
    const me = make(0), other = make(-10)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const input = { state: { fire: false }, external: {} }
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas, time: 0, input } as unknown as Game
    // The camera's zoom, as ChaseCamera listens for it on the canvas.
    let distance = 10
    canvas.addEventListener('wheel', ((e: { deltaY: number; preventDefault(): void }) => { e.preventDefault(); distance *= Math.exp(e.deltaY * 0.001) }) as Listener)
    const bungee = new Bungee(game, {
      self: () => 1, vehicleOf: (id: number) => (id === 1 ? me : id === 3 ? other : undefined),
      idOfBody: h => (h === other.body.handle ? 3 : h === me.body.handle ? 1 : null),
      owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time, inHand: () => true,
    }, win)
    const step = (n: number) => { for (let i = 0; i < n; i++) { game.time += 0.02; bungee.fixedUpdate(0.02); world.step() } }
    try {
      expect(bungee.launch([0, -1.1, -8.8])).toBe(true)
      for (let i = 0; i < 100 && bungee.mine?.hook; i++) step(1)
      expect(bungee.mine?.to, 'the cord is tied to the other vehicle').toBe(3)
      step(5)
      const rest = bungee.mine!.rest
      for (const deltaY of [100, 100, -100, 100, -100, -100, 100]) {
        const before = distance
        const routed = wheel(deltaY, ctrlKey)
        expect(routed.reachedCanvas, 'the gear never swallows the wheel').toBe(true)
        expect(distance, 'the camera zoomed').not.toBe(before)
        step(1)
      }
      expect(bungee.mine!.rest, 'the cord length is untouched').toBe(rest)
    } finally {
      bungee.dispose()
      world.free()
    }
  })
})
