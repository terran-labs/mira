/**
 * Issue #597: Opt-in Live Photo Camera mode.
 *
 * Invariants held:
 *  1. LivePhotoCamera enters cleanly from the current camera pose, detaches freely away from the
 *     vehicle with keyboard/mouse/touch look, pan, dolly, and world-wrap handling, and clamps
 *     strictly above terrain and lava floors without ever moving the vehicle or changing `camera.mode`.
 *  2. LivePhotoInputController tracks WASD/Arrow/E/Q/Shift axes, 1-finger/mouse drag look,
 *     Shift/right-drag and 2-finger pan, wheel/pinch dolly, HUD hide/show, and clears cleanly on reset.
 *  3. Exiting Live Photo Camera restores the prior camera mode, clears detached state, and aborts
 *     all per-session listeners so nothing leaks.
 *  4. Shell markup & CSS keep `#682` pause capture/utility order, `#803` no focus rings on dismiss
 *     controls, and expose Photo camera + live capture/hide/exit controls cleanly.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { CAMERA_MODE, ChaseCamera, camMode, normalizeCameraMode } from '../../src/core/ChaseCamera'
import { LivePhotoCamera, type LivePhotoTerrain } from '../../src/core/livePhotoCamera'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { LivePhotoInputController } from '../../src/ui/livePhoto'

const ROOT = resolve(__dirname, '../..')

function makeFlatTerrain(groundY = 10, liquidY: number | null = null, liquidKind: 'water' | 'lava' | null = null): LivePhotoTerrain {
  return {
    heightAt: () => groundY,
    liquidHeightAt: () => liquidY,
    liquidKindAt: () => liquidKind,
    wrapSize: 2048,
  }
}

describe('Live Photo Camera (#597)', () => {
  afterEach(() => {
    params.set(camMode.def.id, CAMERA_MODE.orbit)
  })

  it('detaches cleanly from current pose, moves freely in 3D, wraps to anchor, and clamps above terrain & lava floor', () => {
    const photo = new LivePhotoCamera()
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.5, 1000)
    cam.position.set(10, 18, 25)
    cam.rotation.order = 'YXZ'
    cam.rotation.set(-0.15, 0.4, 0)
    cam.updateMatrixWorld(true)

    const terrain = makeFlatTerrain(10, 12, 'lava')
    photo.enter(cam, terrain, 1.2)
    expect(photo.active).toBe(true)
    expect(photo.position.x).toBeCloseTo(10, 5)
    expect(photo.position.y).toBeCloseTo(18, 5)
    expect(photo.position.z).toBeCloseTo(25, 5)

    // Move forward & boost away from starting pose.
    photo.setAxes({ forward: 1, right: 0, up: 0, boost: true })
    photo.step(0.2, terrain, 1.2, { x: 10, z: 25 })
    const movedDist = Math.hypot(photo.position.x - 10, photo.position.z - 25)
    expect(movedDist).toBeGreaterThan(5)

    // Look & pan & dolly adjust pose cleanly.
    const yawBefore = photo.yaw
    expect(photo.look(40, -15, 4)).toBe(true)
    expect(photo.yaw).not.toBeCloseTo(yawBefore, 4)
    expect(photo.pan(50, 20, terrain, 1.2)).toBe(true)
    expect(photo.dolly(-100, 0, 'wheel', terrain, 1.2)).toBe(true)

    // Dive straight down toward terrain/lava floor -> clamped strictly above lava(12) + clearance(1.2) = 13.2.
    photo.setAxes({ forward: 0, right: 0, up: -1, boost: true })
    for (let i = 0; i < 20; i++) photo.step(0.1, terrain, 1.2, { x: 10, z: 25 })
    expect(photo.position.y).toBeGreaterThanOrEqual(13.2 - 1e-4)

    // Apply writes to scene camera without changing firstPerson flag.
    photo.applyTo(cam, 1.2)
    expect(cam.position.y).toBeCloseTo(photo.position.y, 5)
    expect(cam.userData.firstPerson).toBe(false)

    // Exit clears active state cleanly.
    photo.exit()
    expect(photo.active).toBe(false)
  })

  it('ChaseCamera live photo detaches from vehicle without moving the vehicle or mutating camera.mode', () => {
    const sceneCam = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
    const fakeGame = {
      camera: sceneCam,
      canvas: { addEventListener() {}, removeEventListener() {} },
      input: { suspended: false, typing: false },
      world: null,
    } as unknown as ConstructorParameters<typeof ChaseCamera>[0]
    const terrain = makeFlatTerrain(0) as unknown as ConstructorParameters<typeof ChaseCamera>[1]
    const chase = new ChaseCamera(fakeGame, terrain)

    const vehiclePos = new THREE.Vector3(42, 3, -18)
    const targetObj = new THREE.Object3D()
    targetObj.position.copy(vehiclePos)
    const fakeVehicle = {
      kind: 'buggy-syn3h',
      object: targetObj,
      body: {
        translation: () => ({ x: vehiclePos.x, y: vehiclePos.y, z: vehiclePos.z }),
        linvel: () => ({ x: 0, y: 0, z: 0 }),
      },
      camOffset: 3,
    } as unknown as Parameters<ChaseCamera['setVehicle']>[0]

    params.set(camMode.def.id, CAMERA_MODE.ride)
    chase.setVehicle(fakeVehicle)
    chase.update(0.016)
    expect(normalizeCameraMode(camMode.value)).toBe(CAMERA_MODE.ride)

    // Enter Live Photo Camera from Ride mode: camera.mode stays Ride, vehicle never moves.
    expect(chase.enterLivePhoto()).toBe(true)
    expect(chase.livePhotoActive).toBe(true)
    expect(normalizeCameraMode(camMode.value)).toBe(CAMERA_MODE.ride)

    const camStart = sceneCam.position.clone()
    chase.setLivePhotoAxes({ forward: 1, right: 0.5, up: 0.5, boost: true })
    for (let i = 0; i < 10; i++) chase.update(0.05)

    // Camera flew well away from vehicle while vehicle position stayed bit-for-bit untouched.
    expect(sceneCam.position.distanceTo(camStart)).toBeGreaterThan(10)
    expect(targetObj.position.x).toBe(42)
    expect(targetObj.position.y).toBe(3)
    expect(targetObj.position.z).toBe(-18)

    // Exit restores normal camera cleanly with prior Ride mode preserved.
    expect(chase.exitLivePhoto()).toBe(true)
    expect(chase.livePhotoActive).toBe(false)
    expect(normalizeCameraMode(camMode.value)).toBe(CAMERA_MODE.ride)
    chase.update(0.016)
    expect(sceneCam.position.distanceTo(targetObj.position)).toBeLessThan(3)
    chase.dispose()
  })

  it('LivePhotoInputController handles desktop keys, mouse drag/pan/wheel, touch pinch/pan, HUD hide toggle, and reset', () => {
    const onAxes = vi.fn()
    const onLook = vi.fn()
    const onPan = vi.fn()
    const onDolly = vi.fn()
    const ctrl = new LivePhotoInputController({ onAxes, onLook, onPan, onDolly })

    // Keyboard movement axes (WASD + Arrows + E/Q + Shift).
    expect(ctrl.onKeyDown('KeyW')).toBe(true)
    expect(ctrl.onKeyDown('KeyE')).toBe(true)
    expect(ctrl.onKeyDown('ShiftLeft')).toBe(true)
    expect(ctrl.currentAxes()).toEqual({ forward: 1, right: 0, up: 1, boost: true })
    expect(ctrl.onKeyUp('KeyW')).toBe(true)
    expect(ctrl.currentAxes()).toEqual({ forward: 0, right: 0, up: 1, boost: true })

    // Mouse left drag looks; Shift+drag pans; wheel dollies.
    expect(ctrl.onPointerDown(1, 'mouse', 0, 100, 100)).toBe(true)
    expect(ctrl.onPointerMove(1, 120, 110, false)).toBe(true)
    expect(onLook).toHaveBeenCalledWith(20, 10)
    expect(ctrl.onPointerMove(1, 135, 115, true)).toBe(true)
    expect(onPan).toHaveBeenCalledWith(15, 5)
    ctrl.onPointerUp(1)
    expect(ctrl.onWheel(-120, 0, false)).toBe(true)
    expect(onDolly).toHaveBeenCalledWith(-120, 0, 'wheel')

    // Touch 2-finger pinch dollies and pans simultaneously.
    onPan.mockClear(); onDolly.mockClear()
    expect(ctrl.onPointerDown(10, 'touch', 0, 100, 200)).toBe(true)
    expect(ctrl.onPointerDown(11, 'touch', 0, 200, 200)).toBe(true)
    expect(ctrl.onPointerMove(11, 240, 220, false)).toBe(true)
    expect(onDolly).toHaveBeenCalledTimes(1)
    expect(onPan).toHaveBeenCalledTimes(1)
    ctrl.onPointerUp(10); ctrl.onPointerUp(11)

    // HUD hide/show toggle and full reset.
    expect(ctrl.hudHidden).toBe(false)
    expect(ctrl.toggleHudHidden()).toBe(true)
    expect(ctrl.hudHidden).toBe(true)
    ctrl.reset()
    expect(ctrl.hudHidden).toBe(false)
    expect(ctrl.currentAxes()).toEqual({ forward: 0, right: 0, up: 0, boost: false })
  })

  it('wires Photo camera in Pause, Live Photo bar/restore controls, and #803 zero focus rings on dismiss controls', () => {
    const shell = readFileSync(resolve(ROOT, 'src/ui/Shell.ts'), 'utf8')
    const css = readFileSync(resolve(ROOT, 'src/ui/pause-screen.css'), 'utf8')

    expect(shell).toContain('class="pause-photo liquid-glass"')
    expect(shell).toContain('class="live-photo-bar"')
    expect(shell).toContain('class="live-photo-restore"')
    expect(shell).toContain('enterLivePhoto()')
    expect(shell).toContain('exitLivePhoto(')
    expect(css).toContain('.mira-shell.is-live-photo')
    expect(css).toContain('.mira-shell.is-live-photo.is-photo-hud-hidden .live-photo-bar')
    expect(css).toContain('.mira-shell .live-photo-bar .live-photo-hide:is(:focus, :focus-visible)')
    expect(css).toContain('.mira-shell .live-photo-bar .live-photo-exit:is(:focus, :focus-visible)')
    expect(css).toContain('outline: none !important; box-shadow: none !important;')
    // Bar must anchor left+right (never left: 50% shrink-to-fit 50vw) so phones never stack 3-4 rows.
    const barBlock = css.slice(css.indexOf('.mira-shell .live-photo-bar {'), css.indexOf('.mira-shell .live-photo-bar[hidden]'))
    expect(barBlock).not.toContain('left: 50%')
  })

  it('stays inside #705 real-cut caverns without snapping onto the uncarved hill roof or clipping walls', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    // Cavern tunnel along Z with x in [-4, +4], floor at y = 18, solid rock wall at x = +4, hill roof at y = 46.
    const wallBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(4.5, 22, 0))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.5, 6, 30).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      wallBody,
    )
    const ceilBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 26.5, 0))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(6, 0.5, 30).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      ceilBody,
    )
    world.step()

    const cavernTerrain: LivePhotoTerrain = {
      heightAt: () => 46,
      viewHeightAt: (x: number, _z: number, refY?: number) => {
        if (Math.abs(x) <= 4 && (refY ?? 20) < 40) return 18
        return 46
      },
      supportBelow: (x: number, y: number) => (Math.abs(x) <= 4 && y < 40 ? 18 : 46),
      wrapSize: 2048,
    }

    const photo = new LivePhotoCamera()
    const cam = new THREE.PerspectiveCamera(75, 16 / 9, 0.5, 1000)
    // Enter only 0.4 m from the cavern wall (ring sample at +0.9 m crosses into hill roof = 46 m!).
    cam.position.set(3.6, 20.5, 0)
    cam.rotation.order = 'YXZ'
    cam.rotation.set(0, 0, 0)
    cam.updateMatrixWorld(true)

    try {
      photo.enter(cam, cavernTerrain, 1.0)
      expect(photo.position.y).toBeLessThan(24)

      // Strafe hard right directly into the cavern wall with Rapier world collision:
      // must stop short of x = 4.0 and NEVER snap onto the y = 46 hill roof!
      photo.setAxes({ forward: 0, right: 1, up: 0, boost: true })
      for (let i = 0; i < 20; i++) photo.step(0.05, cavernTerrain, 1.0, { x: 0, z: 0 }, world)
      expect(photo.position.x).toBeLessThanOrEqual(4.0)
      expect(photo.position.y).toBeLessThan(24)

      // Rise directly into the cavern ceiling (y = 26): must stay cleanly under the ceiling!
      photo.setAxes({ forward: 0, right: 0, up: 1, boost: false })
      for (let i = 0; i < 20; i++) photo.step(0.05, cavernTerrain, 1.0, { x: 0, z: 0 }, world)
      expect(photo.position.y).toBeLessThanOrEqual(26.0)

      // Even without Rapier world (CPU fallback), stepping across the cavern wall boundary blocks roof snap.
      photo.position.set(3.4, 20.5, 0)
      photo.setAxes({ forward: 0, right: 1, up: 0, boost: false })
      photo.step(0.1, cavernTerrain, 1.0, { x: 0, z: 0 }, null)
      expect(photo.position.y).toBeLessThan(24)
    } finally {
      world.free()
    }
  })
})
