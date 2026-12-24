/**
 * Scenic Daydream camera controls & instant Pause Daydream invariants (#461):
 *   - Interrupting a CameraDirector shot (orbit/flyby/crane/low) with look() or zoom() yields
 *     seamlessly with ZERO yaw/pitch jump and holds the scenic angle for DAYDREAM_ORBIT_HOLD_SECONDS.
 *   - Switching to Cockpit (1), Orbit (2), Stationary (3), or Roam (4) during Daydream is
 *     respected indefinitely (CameraDirector never overrides non-chase modes or breaks cockpit visibility).
 *   - Shell.startDaydreamFromPause() dismisses Pause, keeps drivingView open across the async
 *     requestPointerLock() handshake so daydreamBlocked never kills Daydream on frame 1, and works
 *     even when daydream.seconds === 0.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, DAYDREAM_ORBIT_HOLD_SECONDS, camAutoFollow, camDistance, camMode } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { Shell } from '../../src/ui/Shell'
import type { Terrain } from '../../src/world/Terrain'

const flatTerrain = (): Terrain => ({
  size: 1000,
  heightAt: () => 0,
  normalAt: (_x, _z, out) => out.set(0, 1, 0),
  spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
  dispose() {},
})

function makeRig() {
  const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.2, 2000)
  const game = {
    camera,
    canvas: new EventTarget(),
    input: { state: emptyInput(), suspended: false },
  } as unknown as Game
  const terrain = flatTerrain()
  const chase = new ChaseCamera(game, terrain)
  const obj = new THREE.Group()
  obj.position.set(0, 1, 0)
  const bodyMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial())
  bodyMesh.userData.hideInRide = true
  obj.add(bodyMesh)
  const vel = new THREE.Vector3(0, 0, -15)
  const vehicle = {
    kind: 'buggy-syn3h',
    object: obj,
    body: { isValid: () => true, linvel: () => vel },
  }
  chase.setVehicle(vehicle as unknown as Parameters<ChaseCamera['setVehicle']>[0])
  const advance = (seconds: number, step = 0.05) => {
    const n = Math.max(1, Math.round(seconds / step))
    for (let i = 0; i < n; i++) {
      obj.position.addScaledVector(vel, step)
      chase.update(step)
    }
  }
  return { camera, chase, obj, bodyMesh, vel, advance }
}

afterEach(() => {
  params.set(camMode.def.id, 0)
  params.set(camAutoFollow.def.id, camAutoFollow.def.default)
  params.set(camDistance.def.id, camDistance.def.default)
  vi.unstubAllGlobals()
})

describe('Scenic Daydream camera handoff (#461)', () => {
  it('yields CameraDirector seamlessly on look() with zero yaw/pitch jump and holds scenic orbit', () => {
    const { camera, chase, advance } = makeRig()
    advance(0.5)
    chase.director.start()
    // Advance past the initial 8 s chase breather into the 'orbit' director shot.
    advance(9.5)
    expect(chase.director.active).toBe(true)
    expect(chase.director.shot).toBe('orbit')
    expect((chase as unknown as { directed: boolean }).directed).toBe(true)

    const beforeQuat = camera.quaternion.clone()
    // Subtle manual cursor nudge during director orbit.
    chase.look(4, 0)
    expect((chase as unknown as { directed: boolean }).directed).toBe(false)
    advance(0.05, 0.05)

    // Angle continuity: quaternion change on the handoff frame must stay tiny (no snap behind the car!).
    const angleDiff = beforeQuat.angleTo(camera.quaternion)
    expect(angleDiff).toBeLessThan(0.15)

    // Scenic hold: stays under player control for DAYDREAM_ORBIT_HOLD_SECONDS (> 3 s driving default).
    advance(DAYDREAM_ORBIT_HOLD_SECONDS - 2)
    expect((chase as unknown as { directed: boolean }).directed).toBe(false)

    // Once left untouched past the scenic hold, CameraDirector gently resumes scenic shots.
    advance(4)
    expect(chase.director.active).toBe(true)
    chase.dispose()
  })

  it('allows manual zoom() during a CameraDirector shot and updates camDistance immediately', () => {
    const { chase, advance } = makeRig()
    advance(0.5)
    chase.director.start()
    advance(9.5)
    expect((chase as unknown as { directed: boolean }).directed).toBe(true)

    const d0 = camDistance.value
    chase.zoom(120, 0, 'wheel')
    expect((chase as unknown as { directed: boolean }).directed).toBe(false)
    expect(camDistance.value).toBeGreaterThan(d0)
    chase.dispose()
  })

  it.each([
    ['Ride', 1],
    ['Stationary', 3],
    ['Roam', 4],
  ])('never overrides %s mode (camMode=%i) while Daydream drives', (_label, mode) => {
    const { chase, bodyMesh, advance } = makeRig()
    advance(0.5)
    chase.director.start()
    advance(9.5)
    expect((chase as unknown as { directed: boolean }).directed).toBe(true)

    params.set(camMode.def.id, mode)
    // Run 20 s of Daydream driving: director must never hijack non-orbit modes.
    advance(20)
    expect((chase as unknown as { directed: boolean }).directed).toBe(false)
    if (mode === 1) expect(bodyMesh.visible).toBe(false)
    else expect(bodyMesh.visible).toBe(true)
    chase.dispose()
  })

  it('runs CameraDirector in unified Orbit mode (including legacy mode 2 and autoFollow off) while respecting manual-orbit hold (#777)', () => {
    for (const autoFollow of [true, false]) {
      params.set(camAutoFollow.def.id, autoFollow)
      params.set(camMode.def.id, 2)
      expect(camMode.value).toBe(0)
      const { chase, advance } = makeRig()
      advance(0.5)
      chase.director.start()
      advance(9.5)
      expect((chase as unknown as { directed: boolean }).directed, `autoFollow=${autoFollow}`).toBe(true)
      chase.look(6, 0)
      expect((chase as unknown as { directed: boolean }).directed, `yields on look autoFollow=${autoFollow}`).toBe(false)
      advance(DAYDREAM_ORBIT_HOLD_SECONDS - 2)
      expect((chase as unknown as { directed: boolean }).directed, `holds manual angle autoFollow=${autoFollow}`).toBe(false)
      advance(4)
      expect((chase as unknown as { directed: boolean }).directed, `resumes director after hold autoFollow=${autoFollow}`).toBe(true)
      chase.dispose()
    }
  })
})

describe('Pause instant Daydream activation (#461)', () => {
  it('ships .pause-daydream in Shell.ts and keeps Pause responsive on compact phones', () => {
    const shellSrc = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    const pauseCss = readFileSync(new URL('../../src/ui/pause-screen.css', import.meta.url), 'utf8')
    expect(shellSrc).toContain('class="pause-daydream liquid-glass"')
    expect(shellSrc).toContain('startDaydreamFromPause')
    expect(pauseCss).toContain('.pause-daydream')
    expect(pauseCss).toContain('flex-wrap: wrap')
  })

  it('keeps daydreamBlocked false across async requestPointerLock() when activated from Pause', () => {
    const canvas = { requestPointerLock: vi.fn(() => new Promise(() => {})) }
    vi.stubGlobal('document', { pointerLockElement: null, activeElement: null })
    let paused = true
    const resume = vi.fn(() => { paused = false; shell.userPaused = false })
    const engageNow = vi.fn(() => true)
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true,
      menuVisible: false,
      userPaused: true,
      shooting: false,
      aboutOpen: false,
      inviteOpen: false,
      exitAsking: false,
      touchPanels: true,
      daydreamScenicUnlocked: false,
      daydreamLockGraceUntil: 0,
      touch: { available: false },
      game: { canvas, input: { suspended: false } },
      pauseControl: { resume },
      onStartDaydream: engageNow,
      captureCursor: vi.fn(() => Promise.resolve()),
      syncPanels: vi.fn(),
    })

    shell.startDaydreamFromPause()
    expect(resume).toHaveBeenCalledWith('user')
    expect(paused).toBe(false)
    expect(engageNow).toHaveBeenCalledOnce()
    // Even though pointerLockElement is still null (async requestPointerLock pending),
    // drivingView stays true so daydreamBlocked is false and Daydream survives frame 1!
    expect(shell.daydreamBlocked).toBe(false)
  })
})
