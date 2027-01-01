/** Cyber Standard air arming, thrust direction, coast and input parity (#778, #1406). */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createVehicle } from '../../src/vehicles'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { COLD_GAS } from '../../src/vehicles/accessories'
import { TouchControls } from '../../src/ui/TouchControls'
import { quickHelp, touchHelp, vehicleHelp } from '../../src/ui/VehicleHelp'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function spawnCyber(heightFn?: (x: number, z: number) => number, config = CYBER_CONFIG.standard) {
  if (!heightFn) {
    const h = harness()
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input }).input = input
    const v = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, config) as Cyber
    v.isLocal = true
    return { h, v, input }
  }
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const scene = new THREE.Scene()
  const input = new Input(new EventTarget() as unknown as Window)
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game
  const nx = 24, nz = 120, spanX = 60, spanZ = 240, x0 = -30, z0 = -200
  const heights = new Float32Array((nx + 1) * (nz + 1))
  for (let ix = 0; ix <= nx; ix++) {
    const x = x0 + (ix / nx) * spanX
    for (let iz = 0; iz <= nz; iz++) {
      const z = z0 + (iz / nz) * spanZ
      heights[ix * (nz + 1) + iz] = heightFn(x, z)
    }
  }
  const hfBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, -80))
  world.createCollider(
    RAPIER.ColliderDesc.heightfield(nz, nx, heights, { x: spanX, y: 1, z: spanZ })
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    hfBody,
  )
  const terrain = {
    size: 512,
    heightAt: heightFn,
    normalAt: (x: number, z: number, out: THREE.Vector3) => {
      const eps = 0.25
      const hx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps)
      const hz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps)
      return out.set(-hx, 1, -hz).normalize()
    },
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  const step = (v: Cyber, n: number) => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
    }
  }
  const v = createVehicle(game, terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, config) as Cyber
  v.isLocal = true
  return { h: { world, game, terrain, step }, v, input }
}

function bodyAxes(v: Cyber) {
  const q = v.body.rotation()
  const m = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
  const right = new THREE.Vector3(), up = new THREE.Vector3(), back = new THREE.Vector3()
  m.extractBasis(right, up, back)
  return { right, up, forward: back.negate() }
}

describe('#778 Cyber Standard airborne thruster controls', () => {
  it('holds W + Space seamlessly off a ramp into uninterrupted nose-aligned air boost without unwanted nose-dive', () => {
    // Flat run-up to z = -25, climbing ramp to z = -42 (peak y = 6 m), then drop-off to y = -25 m.
    const rampCliff = (_x: number, z: number) => {
      if (z > -25) return 0
      if (z >= -42) return ((-25 - z) / 17) * 6
      return -25
    }
    const { h, v, input } = spawnCyber(rampCliff)
    h.step(v, 50)
    expect(v.wheelsGrounded).toBe(4)

    // Accelerate toward the ramp on W until reaching the ramp foot, then hold W + Space straight off the lip.
    input.state.y = 1
    for (let i = 0; i < 120 && v.body.translation().z > -22; i++) h.step(v, 1)
    input.state.special = true
    let sawGroundBoost = false
    let airBoostSteps = 0
    let minForwardYDuringUnarmedAir = 1
    for (let i = 0; i < 200 && airBoostSteps < 20; i++) {
      h.step(v, 1)
      if (!v.thrusterAirborne && v.thrusterMode === 'boost') sawGroundBoost = true
      if (v.thrusterAirborne && v.thrusterFuel > 0.05) {
        airBoostSteps++
        expect(v.thrusterMode).toBe('boost')
        minForwardYDuringUnarmedAir = Math.min(minForwardYDuringUnarmedAir, bodyAxes(v).forward.y)
      }
    }
    expect(sawGroundBoost).toBe(true)
    expect(airBoostSteps).toBeGreaterThanOrEqual(20)
    // Because W is still held unchanged from takeoff, air-arming prevents pitching the nose down into a nosedive.
    expect(minForwardYDuringUnarmedAir).toBeGreaterThan(-0.15)

    // Releasing W and pressing S arms pitch immediately and pulls the nose up cleanly while still high in the air.
    const pitchBefore = bodyAxes(v).forward.y
    input.state.special = false
    input.state.y = -1
    h.step(v, 25)
    expect(bodyAxes(v).forward.y).toBeGreaterThan(pitchBefore + 0.15)
    v.dispose()
  })

  it('air-arming latch stops held W across a jump lip from draining attitude fuel when Space is off', () => {
    const cliff = (_x: number, z: number) => (z > -20 ? 0 : -40)
    const { h, v, input } = spawnCyber(cliff)
    h.step(v, 60)
    input.state.y = 1
    let enteredAir = false
    for (let i = 0; i < 160; i++) {
      h.step(v, 1)
      if (v.thrusterAirborne) {
        enteredAir = true
        // Held W unchanged across takeoff must not fire attitude thrusters or burn cold-gas fuel.
        expect(v.thrusterMode).toBe('off')
        expect(v.thrusterFuel).toBeCloseTo(1, 5)
      }
    }
    expect(enteredAir).toBe(true)
    // Releasing W and re-pressing arms pitch immediately.
    input.state.y = 0
    h.step(v, 2)
    input.state.y = 1
    h.step(v, 10)
    expect(v.thrusterMode).toBe('attitude')
    expect(v.thrusterFuel).toBeLessThan(1)
    v.dispose()
  })

  it('can lift again in midair, switch to boost, brake without reversing and lift again', () => {
    const { h, v, input } = spawnCyber()
    h.step(v, 90)
    input.state.special = true
    h.step(v, 55)
    expect(v.thrusterAirborne).toBe(true)
    input.state.special = false
    h.step(v, 4)
    expect(v.thrusterMode).toBe('off')
    const vy = v.body.linvel().y
    input.state.special = true
    h.step(v, 12)
    expect(v.thrusterMode).toBe('lift')
    expect(v.body.linvel().y).toBeGreaterThan(vy)
    input.state.y = 1
    h.step(v, 25)
    expect(v.thrusterMode).toBe('boost')
    const speed = -v.body.linvel().z
    expect(speed).toBeGreaterThan(0)
    input.state.y = -1
    h.step(v, 15)
    expect(v.thrusterMode).toBe('retro')
    expect(-v.body.linvel().z).toBeLessThan(speed)
    h.step(v, 60)
    expect(-v.body.linvel().z).toBeGreaterThanOrEqual(-0.01)
    expect(Math.abs(v.body.angvel().x)).toBeLessThan(0.05)
    input.state.y = 0
    h.step(v, 1)
    expect(v.thrusterMode).toBe('lift')
    v.dispose()
  })

  it.each([['x','z'], ['y','x'], ['w','y']] as const)('coasts after releasing %s without spending fuel', (key, axis) => {
    for (const sign of [-1, 1]) {
      const { h, v, input } = spawnCyber()
      v.teleport(new THREE.Vector3(0, 140, 0), 0)
      h.step(v, 30)
      input.state[key] = sign
      h.step(v, 20)
      const rate = v.body.angvel()[axis]
      expect(rate * sign).toBeLessThan(0)
      if (key === 'w') expect(Math.abs(bodyAxes(v).right.y)).toBeLessThan(0.05)
      input.state[key] = 0
      const fuel = v.thrusterFuel
      h.step(v, Math.round(0.5 / FIXED_DT))
      expect(v.thrusterMode).toBe('off')
      expect(v.thrusterFuel).toBeGreaterThanOrEqual(fuel)
      const kept = v.body.angvel()[axis] / rate
      expect(kept).toBeGreaterThan(0.85)
      expect(kept).toBeLessThan(1)
      v.dispose()
    }
  })

  it('adds lift on a low descending approach only with Space held', () => {
    function change(height: number, vy: number, held: boolean) {
      const { h, v, input } = spawnCyber()
      v.teleport(new THREE.Vector3(0, height, 0), 0)
      v.body.setLinvel({ x: 0, y: vy, z: 0 }, true)
      input.state.special = held
      h.step(v, 2)
      const delta = v.body.linvel().y - vy
      v.dispose()
      return delta
    }
    expect(change(5, -10, true)).toBeGreaterThan(change(50, -10, true))
    expect(change(5, 10, true)).toBeCloseTo(change(50, 10, true))
    expect(change(5, -10, false)).toBeCloseTo(change(50, -10, false))
  })

  it('shares a six second full burn with the world and preserves tank fraction on a live edit', () => {
    const burn = params.get('cyber.thrusterBurn')!
    expect(burn.def).toMatchObject({ scope: 'world', default: 6 })
    const { h, v, input } = spawnCyber()
    h.step(v, 90)
    input.state.special = true
    h.step(v, Math.round(3 / FIXED_DT))
    expect(v.thrusterFuel).toBeCloseTo(0.5)
    params.set(burn.def.id, 2)
    h.step(v, Math.round(1 / FIXED_DT) + 1)
    expect(v.thrusterFuel).toBe(0)
    v.dispose()
  })

  it('supports optional Mouse 4 and Mouse 5 side thumb buttons for directional yaw without side effects when suspended', () => {
    const target = new EventTarget() as unknown as Window
    const input = new Input(target)
    const dispatch = (type: string, button: number) => {
      const ev = new Event(type, { cancelable: true })
      Object.defineProperty(ev, 'button', { value: button })
      ;(target as unknown as EventTarget).dispatchEvent(ev)
      return ev
    }
    const down4 = dispatch('pointerdown', 3)
    expect(down4.defaultPrevented).toBe(true)
    expect(input.poll().w).toBe(-1)
    dispatch('pointerup', 3)
    expect(input.poll().w).toBe(0)

    const down5 = dispatch('pointerdown', 4)
    expect(down5.defaultPrevented).toBe(true)
    expect(input.poll().w).toBe(1)
    // Suspending clears mouse roll and stops intercepting side buttons.
    input.suspended = true
    expect(input.poll().w).toBe(0)
    const menuDown = dispatch('pointerdown', 3)
    expect(menuDown.defaultPrevented).toBe(false)
  })

  it('gives Cyber Standard touch controls 3-column YAW L/R and morphs BRAKE to LIFT while airborne', () => {
    const makeBtn = (action: string, text: string) => {
      const attrs = new Map<string, string>()
      const classes = new Set<string>()
      const label = { textContent: text }
      return {
        dataset: { action },
        hidden: false,
        querySelector: () => label,
        label,
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
        classList: {
          toggle: (c: string, force?: boolean) => { if (force) classes.add(c); else classes.delete(c) },
          contains: (c: string) => classes.has(c),
        },
      }
    }
    const up = makeBtn('throttleUp', 'THR +')
    const down = makeBtn('throttleDown', 'THR −')
    const special = makeBtn('special', 'WINGS')
    const brakes = makeBtn('brakes', 'BRAKE')
    const elementAttrs = new Map<string, string>()
    const docProps = new Map<string, string>()
    const origDoc = (globalThis as unknown as { document?: unknown }).document
    ;(globalThis as unknown as { document: unknown }).document = {
      documentElement: {
        dataset: {} as Record<string, string>,
        style: { setProperty: (k: string, v: string) => docProps.set(k, v) },
      },
    }
    try {
      const input = new Input(new EventTarget() as unknown as Window)
      const controls = Object.assign(Object.create(TouchControls.prototype), {
        input,
        available: true,
        active: true,
        kind: 'buggy',
        config: 0,
        airLiftReady: false,
        hoverSubEnabled: false,
        hoverSubActive: false,
        hoverCanDive: false,
        jetThrottleLatch: null,
        thrust: new Set<string>(),
        resetters: [],
        trimResetters: [],
        throttleButtons: [up, down],
        specialButton: special,
        brakesButton: brakes,
        element: {
          dataset: {} as Record<string, string>,
          toggleAttribute: (name: string, force?: boolean) => { if (force) elementAttrs.set(name, ''); else elementAttrs.delete(name) },
        },
        syncHandedness: vi.fn(),
        reset: vi.fn(),
      }) as TouchControls

      // Cyber Standard (config 0): 3-column YAW R / YAW L + THRUST + BRAKE (grounded).
      controls.setVehicleKind('cyber', CYBER_CONFIG.standard)
      expect(docProps.get('--thumb-columns')).toBe('3')
      expect(elementAttrs.has('data-trim')).toBe(true)
      expect(up.hidden).toBe(false)
      expect(down.hidden).toBe(false)
      expect(up.label.textContent).toBe('YAW R')
      expect(down.label.textContent).toBe('YAW L')
      expect(special.hidden).toBe(false)
      expect(special.label.textContent).toBe('THRUST')
      expect(brakes.label.textContent).toBe('BRAKE')

      // Pressing YAW R / YAW L writes external.w (not external.z).
      ;(controls as unknown as { thrust: Set<string> }).thrust.add('throttleUp')
      ;(controls as unknown as { syncThrust(): void }).syncThrust()
      expect(input.external.w).toBe(1)
      expect(input.external.z).toBe(0)

      // Airborne morphs BRAKE -> LIFT; landing restores BRAKE.
      controls.setAirLiftReady(true)
      expect(brakes.label.textContent).toBe('LIFT')
      expect(brakes.getAttribute('aria-label')).toContain('VTOL')
      controls.setAirLiftReady(false)
      expect(brakes.label.textContent).toBe('BRAKE')

      // Non-thruster Cyber config (Leviathan 6x6): back to 2-column grid, no YAW L/R or LIFT.
      controls.setVehicleKind('cyber', CYBER_CONFIG.leviathan)
      expect(docProps.get('--thumb-columns')).toBe('2')
      expect(up.hidden).toBe(true)
      expect(down.hidden).toBe(true)
      expect(special.hidden).toBe(true)
      controls.setAirLiftReady(true)
      expect(brakes.label.textContent).toBe('BRAKE')
    } finally {
      ;(globalThis as unknown as { document?: unknown }).document = origDoc
    }
  })

  it('documents Space: lift, Shift belly lift, Q/E yaw, and touch LIFT + YAW L/R accurately', () => {
    const help = vehicleHelp('cyber').join(' ')
    expect(help).toContain('air lift')
    expect(help).toContain('Shift belly lift')
    expect(help).toContain('Q / E yaw')
    expect(quickHelp('cyber').join(' ')).toContain('Space: lift')
    expect(touchHelp('cyber')).toContain('LIFT')
    expect(touchHelp('cyber')).toContain('YAW L / YAW R')
    expect(COLD_GAS.title).toContain('Space to lift')
    expect(COLD_GAS.title).toContain('Shift belly lift')
  })

  it('keeps Shift belly VTOL lift and W/S pitch active at zero horizontal speed after a standing Space pop', () => {
    const { h, v, input } = spawnCyber()
    h.step(v, 90)
    expect(v.wheelsGrounded).toBe(4)

    // Standing vertical Space pop from 0 m/s horizontal speed.
    input.state.special = true
    h.step(v, 45)
    expect(v.thrusterAirborne).toBe(true)
    expect(v.thrusterMode).toBe('lift')

    // Release Space briefly, still near 0 m/s horizontal speed.
    input.state.special = false
    h.step(v, 4)

    // Hold Shift (belly lift) + S (pitch up) without Space: ground creep must NOT suppress air thrusters.
    const pitchBefore = bodyAxes(v).forward.y
    input.state.brakes = true
    input.state.y = -1
    h.step(v, 18)
    expect(v.creeping).toBe(false)
    expect(v.thrusterMode).toBe('lift')
    expect(bodyAxes(v).forward.y).toBeGreaterThan(pitchBefore + 0.1)

    v.dispose()
  })
})
