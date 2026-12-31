/**
 * Pause freeze & paused Photo Camera framing invariants (#1694).
 *
 * Bugs these catch:
 *   1. Opening Photo Camera from the Pause screen unpausing the game (`pauseControl.resume('user')`)
 *      so animals, NPCs, bots, and world animation keep moving while framing shots.
 *   2. Shared world clocks (`dayNow`, `weatherTime`, `waterTime`) and Three's `nodeFrame.time`
 *      advancing during `Game.redrawPaused()` as wall time passes.
 *   3. Animals and NPCs (Glacial Yeti family, polar bears, perched Alpine sky birds) drifting or
 *      twisting their heads to track the moving camera while paused, or teleporting on resume.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { faunaDetail, faunaRange } from '../../shared/faunaParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { CAMERA_MODE, ChaseCamera, camMode } from '../../src/core/ChaseCamera'
import { Game } from '../../src/core/Game'
import { roomSeconds } from '../../src/core/clock'
import { qualityProfile } from '../../src/core/quality'
import { Shell } from '../../src/ui/Shell'
import { LivePhotoInputController } from '../../src/ui/livePhoto'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { createAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { dayNow, setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { NotingSampler } from '../../src/world/terrain/groundTiles'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { setWaterClock, waterTime } from '../../src/world/water/seaWaves'
import { setWeatherClock, weatherTime } from '../../src/world/weather/wind'

const ROOT = resolve(__dirname, '../..')
const savedParams = params.snapshot('all')

afterEach(() => {
  params.applySnapshot(savedParams)
  setDayClock(roomSeconds)
  setWeatherClock(roomSeconds)
  setWaterClock(() => 0)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Pause freeze and paused Photo Camera framing (#1694)', () => {
  it('freezes dayNow, weatherTime, waterTime, and nodeFrame.time across repeated Game.redrawPaused() calls and resumes cleanly', () => {
    let perfMs = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => perfMs)
    let wallSec = 1_800_000_100
    setDayClock(() => wallSec)
    setWeatherClock(() => wallSec + 10)
    setWaterClock(() => wallSec + 20)
    // Advance past seaWaves.ts CLOCK_SWITCH_SECONDS (1.2 s) so waterTime() is reading the installed clock.
    perfMs += 2_000
    expect(waterTime()).toBe(1_800_000_120)

    vi.stubGlobal('document', { hidden: false })
    const nodeFrame = { frameId: 7, time: 42.5, deltaTime: 0.016, lastTime: 1000, update: vi.fn() }
    const stopAnim = vi.fn()
    const renderer = {
      setAnimationLoop: vi.fn(),
      _animation: { stop: stopAnim },
      _nodes: { nodeFrame },
      render: vi.fn(() => {
        nodeFrame.update()
      }),
    }

    const observed: Array<{ day: number; weather: number; water: number; shaderTime: number }> = []
    const probeSystem = {
      prepareWorldCapture() {
        observed.push({ day: dayNow(), weather: weatherTime(), water: waterTime(), shaderTime: nodeFrame.time })
      },
    }

    const game = Object.assign(Object.create(Game.prototype), {
      canvas: { style: { visibility: '' } },
      started: true,
      paused: false,
      pausedClockSnapshot: null,
      holdDraws: false,
      captureLoop: null,
      renderer,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      systems: [probeSystem],
      postChain: null,
      framePacer: { reset: vi.fn() },
      last: 0,
      lastDraw: 100,
      lastRafTime: 100,
      pendingPhysicsMs: 25,
      accumulator: 0.012,
      drawPresentedWorld: vi.fn(() => {
        nodeFrame.update()
      }),
    }) as Game

    // Pause at t = wallSec: clocks are snapshotted at this exact instant.
    game.pause()
    expect(game.isPaused).toBe(true)

    // Advance live wall clocks by 15 s while paused and trigger 5 paused redraws.
    for (let i = 0; i < 5; i++) {
      wallSec += 3
      game.redrawPaused()
    }

    expect(observed).toHaveLength(5)
    for (const sample of observed) {
      expect(sample.day).toBe(1_800_000_100)
      expect(sample.weather).toBe(1_800_000_110)
      expect(sample.water).toBe(1_800_000_120)
      expect(sample.shaderTime).toBe(42.5)
    }

    // Outside drawWorldCapture, live clocks are never permanently stuck.
    expect(dayNow()).toBe(1_800_000_115)
    expect(weatherTime()).toBe(1_800_000_125)
    expect(waterTime()).toBe(1_800_000_135)

    // Resuming drops paused time cleanly (accumulator & pendingPhysicsMs reset to 0).
    game.resume()
    expect(game.isPaused).toBe(false)
    expect((game as unknown as { accumulator: number }).accumulator).toBe(0)
    expect((game as unknown as { pendingPhysicsMs: number }).pendingPhysicsMs).toBe(0)
  })

  it('keeps the game paused when opening Photo Camera from Pause, frames smoothly via camera-only rAF, and exits back to Pause', () => {
    const rafQueue = new Map<number, FrameRequestCallback>()
    let nextRaf = 1
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      const id = nextRaf++
      rafQueue.set(id, cb)
      return id
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { rafQueue.delete(id) })
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })

    const classSet = new Set<string>(['is-paused'])
    const statusEl = { textContent: '' }
    const barEl = { hidden: true }
    const restoreEl = { hidden: true }
    const veilEl = { hidden: false, inert: false, focus: vi.fn() }
    const element = {
      classList: {
        add: (...cs: string[]) => cs.forEach(c => classSet.add(c)),
        remove: (...cs: string[]) => cs.forEach(c => classSet.delete(c)),
        toggle: (c: string, on?: boolean) => { if (on) classSet.add(c); else classSet.delete(c) },
        contains: (c: string) => classSet.has(c),
      },
      querySelector: (sel: string) => {
        if (sel === '.live-photo-status') return statusEl
        if (sel === '.live-photo-bar') return barEl
        if (sel === '.live-photo-restore') return restoreEl
        if (sel === '.pause-veil') return veilEl
        return { hidden: false, textContent: '' }
      },
    }

    const canvas = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
    const sceneCam = new THREE.PerspectiveCamera(75, 16 / 9, 0.5, 1000)
    const fakeGame = {
      camera: sceneCam,
      canvas,
      input: { suspended: true, typing: false, mouseFire: false, releaseHeld: vi.fn(), poll: vi.fn() },
      world: null,
      isPaused: true,
      redrawPaused: vi.fn(),
    }
    const flatTerrain = { heightAt: () => 0, liquidHeightAt: () => null, liquidKindAt: () => null, wrapSize: 2048 }
    const chase = new ChaseCamera(
      fakeGame as unknown as ConstructorParameters<typeof ChaseCamera>[0],
      flatTerrain as unknown as ConstructorParameters<typeof ChaseCamera>[1],
    )
    const vehiclePos = new THREE.Vector3(12, 2, -8)
    const targetObj = new THREE.Object3D()
    targetObj.position.copy(vehiclePos)
    chase.setVehicle({
      kind: 'buggy-syn3h',
      object: targetObj,
      body: { translation: () => ({ x: 12, y: 2, z: -8 }), linvel: () => ({ x: 0, y: 0, z: 0 }) },
      camOffset: 3,
    } as unknown as Parameters<ChaseCamera['setVehicle']>[0])
    chase.update(0.016)

    const pauseResume = vi.fn()
    const pauseOrbitReset = vi.fn()
    const whisper = vi.fn()
    const shell = Object.assign(Object.create(Shell.prototype), {
      element,
      started: true,
      menuVisible: false,
      dropping: false,
      savedEntering: false,
      aboutOpen: false,
      inviteOpen: false,
      exitAsking: false,
      userPaused: true,
      _livePhotoOpen: false,
      pausedPhotoRaf: null,
      pausedPhotoLastMs: 0,
      pausedPhotoMoving: false,
      pausedPhotoRedrawPending: false,
      pauseControl: { paused: true, reason: 'user', pause: vi.fn(), resume: pauseResume, subscribe: vi.fn() },
      pauseOrbit: { reset: pauseOrbitReset },
      whisper,
      releaseCursor: vi.fn(),
      syncPanels: vi.fn(),
      touch: { available: false, inUse: false, enabled: false, cancelActive: vi.fn() },
      cinematic: chase,
      game: fakeGame,
    }) as Shell

    const inputCtrl = new LivePhotoInputController({
      onAxes: axes => {
        chase.setLivePhotoAxes(axes)
        ;(shell as unknown as { syncPausedPhotoPump(a: typeof axes): void }).syncPausedPhotoPump(axes)
      },
      onLook: (dx, dy) => {
        if (chase.livePhotoLook(dx, dy) && (shell as unknown as { userPaused: boolean }).userPaused) {
          ;(shell as unknown as { requestPausedPhotoRedraw(): void }).requestPausedPhotoRedraw()
        }
      },
      onPan: (dx, dy) => {
        if (chase.livePhotoPan(dx, dy) && (shell as unknown as { userPaused: boolean }).userPaused) {
          ;(shell as unknown as { requestPausedPhotoRedraw(): void }).requestPausedPhotoRedraw()
        }
      },
      onDolly: (dy, mode, src) => {
        if (chase.livePhotoDolly(dy, mode, src) && (shell as unknown as { userPaused: boolean }).userPaused) {
          ;(shell as unknown as { requestPausedPhotoRedraw(): void }).requestPausedPhotoRedraw()
        }
      },
    })
    ;(shell as unknown as { livePhotoInput: LivePhotoInputController }).livePhotoInput = inputCtrl

    try {
      // Entering Photo Camera while paused MUST keep the game paused (never call pauseControl.resume).
      expect(shell.enterLivePhoto()).toBe(true)
      expect(pauseResume).not.toHaveBeenCalled()
      expect(fakeGame.isPaused).toBe(true)
      expect(classSet.has('is-paused')).toBe(true)
      expect(classSet.has('is-live-photo')).toBe(true)
      expect(veilEl.inert).toBe(true)
      expect(statusEl.textContent.startsWith('Paused ·')).toBe(true)
      expect(fakeGame.redrawPaused).toHaveBeenCalledTimes(1)

      // Mouse look & dolly immediately update the paused camera and coalesce one redrawPaused rAF.
      const beforeQuat = sceneCam.quaternion.clone()
      const beforePos = sceneCam.position.clone()
      inputCtrl.onPointerDown(1, 'mouse', 0, 100, 100)
      inputCtrl.onPointerMove(1, 140, 115, false)
      inputCtrl.onPointerUp(1)
      inputCtrl.onWheel(-120, 0, false)
      expect(sceneCam.quaternion.angleTo(beforeQuat)).toBeGreaterThan(0.01)
      expect(sceneCam.position.distanceTo(beforePos)).toBeGreaterThan(0.01)
      expect(rafQueue.size).toBe(1)

      // Flush look/dolly rAF -> redrawPaused fires once and no idle rAF remains.
      const firstCb = [...rafQueue.values()][0]
      rafQueue.clear()
      firstCb(1016)
      expect(fakeGame.redrawPaused).toHaveBeenCalledTimes(2)
      expect(rafQueue.size).toBe(0)

      // Holding W steps ONLY LivePhotoCamera while paused, moving camera cleanly without moving vehicle.
      const posBeforeWalk = sceneCam.position.clone()
      inputCtrl.onKeyDown('KeyW')
      expect(rafQueue.size).toBe(1)
      const walkCb = [...rafQueue.values()][0]
      rafQueue.clear()
      walkCb(1048)
      expect(sceneCam.position.distanceTo(posBeforeWalk)).toBeGreaterThan(0.1)
      expect(targetObj.position.distanceTo(vehiclePos)).toBe(0)
      expect(fakeGame.redrawPaused).toHaveBeenCalledTimes(3)

      // Releasing W stops the rAF pump cleanly on next frame (zero idle rAFs).
      inputCtrl.onKeyUp('KeyW')
      const stopCb = [...rafQueue.values()][0]
      rafQueue.clear()
      stopCb(1064)
      expect(rafQueue.size).toBe(0)

      // Exiting Photo Camera returns cleanly to the Pause screen while staying paused.
      shell.exitLivePhoto(true)
      expect(shell.livePhotoOpen).toBe(false)
      expect(pauseResume).not.toHaveBeenCalled()
      expect(classSet.has('is-paused')).toBe(true)
      expect(classSet.has('is-live-photo')).toBe(false)
      expect(veilEl.inert).toBe(false)
      expect(whisper).toHaveBeenLastCalledWith(true)
      expect(fakeGame.input.suspended).toBe(true)
    } finally {
      chase.dispose()
      params.set(camMode.def.id, CAMERA_MODE.orbit)
    }

    // CSS invariant: paused Photo Camera keeps toolbar visible while hiding pause veil and pause actions.
    const css = readFileSync(resolve(ROOT, 'src/ui/pause-screen.css'), 'utf8')
    expect(css).toContain('.mira-shell.is-paused > :not(.shell-minimap, .pause-veil, .bottom-stack, .live-photo-bar, .live-photo-restore')
    expect(css).toContain('.mira-shell.is-paused.is-live-photo .pause-veil')
    expect(css).toContain('.mira-shell.is-paused.is-live-photo .pause-actions')
  })

  it('freezes Glacial Yetis and Polar Bears across paused camera framing and resumes without a giant jump', () => {
    let wallSec = 1_800_000_000
    setDayClock(() => wallSec)
    params.set(qualityProfile.def.id, 2)
    params.set(faunaRange.def.id, 1)
    params.set(faunaDetail.def.id, 1)

    const glacial = planetById('ice')!
    const data = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
    const sampler = new NotingSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.5, 2000)
    const fakeGame = { scene, camera, isPaused: false, worldInView: true, landingSettled: true } as unknown as Game

    const ctx: WorldFaunaContext = {
      game: fakeGame,
      data,
      sampler,
      liquidHeightAt: () => -100,
    }

    const residents = createGlacialResidents(ctx)
    try {
      const camp = residents.plans.yeti
      expect(camp).toBeTruthy()
      camera.position.set(camp!.x + 12, sampler.heightAt(camp!.x + 12, camp!.z + 10) + 3, camp!.z + 10)

      // Advance live frames so Yetis and bears are active and moving.
      for (let i = 1; i <= 20; i++) {
        wallSec += 0.1
        residents.update(i * 0.1)
      }

      const snapshot = () => residents.group.children.map((child) => {
        const bones: number[] = []
        child.traverse((node) => {
          if ((node as THREE.Bone).isBone) {
            bones.push(node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w)
          }
        })
        return {
          name: child.name,
          x: child.position.x,
          y: child.position.y,
          z: child.position.z,
          ry: child.rotation.y,
          bones,
        }
      })

      // Pause and orbit/fly camera around the Yeti camp while wall clock advances 15 s.
      ;(fakeGame as unknown as { isPaused: boolean }).isPaused = true
      const frozen = snapshot()
      const frozenShown = residents.shownSeconds

      for (let k = 1; k <= 6; k++) {
        wallSec += 2.5
        const ang = k * 0.9
        camera.position.set(camp!.x + Math.cos(ang) * 14, camera.position.y + 0.5, camp!.z + Math.sin(ang) * 14)
        residents.update(2.0)
        expect(residents.shownSeconds).toBe(frozenShown)
        const after = snapshot()
        expect(after.length).toBe(frozen.length)
        for (let i = 0; i < frozen.length; i++) {
          expect(after[i].x, `${frozen[i].name} x`).toBe(frozen[i].x)
          expect(after[i].y, `${frozen[i].name} y`).toBe(frozen[i].y)
          expect(after[i].z, `${frozen[i].name} z`).toBe(frozen[i].z)
          expect(after[i].ry, `${frozen[i].name} ry`).toBe(frozen[i].ry)
          expect(after[i].bones, `${frozen[i].name} bones`).toEqual(frozen[i].bones)
        }
      }

      // Resume with a normal 16 ms frame step: shownSeconds eases gently without teleporting +15 s at once.
      ;(fakeGame as unknown as { isPaused: boolean }).isPaused = false
      residents.update(2.016)
      expect(residents.shownSeconds - frozenShown).toBeLessThan(0.1)
    } finally {
      residents.dispose()
    }
  })

  it('freezes Alpine sky birds including perched head-turn gaze while paused camera moves close by', () => {
    let wallSec = 1_800_000_000
    setDayClock(() => wallSec)
    params.set(qualityProfile.def.id, 2)
    params.set(faunaRange.def.id, 1)
    params.set(faunaDetail.def.id, 1)

    const seed = 373048
    applyPlanet('alpine', seed, { nameSeed: 1, resetWorld: true, fresh: true })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    const sampler = new NotingSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.5, 2000)
    const fakeGame = { scene, camera, isPaused: false, worldInView: true, landingSettled: true } as unknown as Game

    const sky = createAlpineSky({
      game: fakeGame,
      data,
      sampler,
      liquidHeightAt: () => seaLevel(),
    })

    try {
      // Advance live frames so sky birds are placed and active.
      for (let i = 1; i <= 15; i++) {
        wallSec += 0.1
        sky.update(i * 0.1)
      }

      const skyGroup = scene.getObjectByName('Alpine sky')!
      expect(skyGroup).toBeTruthy()

      const snapshotBirds = () => skyGroup.children.map((child) => {
        const bones: number[] = []
        child.traverse((node) => {
          if ((node as THREE.Bone).isBone) {
            bones.push(node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w)
          }
        })
        return {
          x: child.position.x + skyGroup.position.x,
          y: child.position.y,
          z: child.position.z + skyGroup.position.z,
          rx: child.rotation.x,
          ry: child.rotation.y,
          rz: child.rotation.z,
          bones,
        }
      })

      ;(fakeGame as unknown as { isPaused: boolean }).isPaused = true
      const anchor = skyGroup.children[0]?.position.clone() ?? new THREE.Vector3()
      const frozen = snapshotBirds()

      // Orbit the paused camera right beside the birds while advancing wall clock by 12 s.
      for (let k = 1; k <= 6; k++) {
        wallSec += 2.0
        const ang = k * 1.05
        camera.position.set(
          anchor.x + skyGroup.position.x + Math.cos(ang) * 5,
          anchor.y + 1,
          anchor.z + skyGroup.position.z + Math.sin(ang) * 5,
        )
        camera.updateMatrixWorld(true)
        sky.update(1.5)

        const after = snapshotBirds()
        expect(after.length).toBe(frozen.length)
        for (let i = 0; i < frozen.length; i++) {
          expect(after[i].x, `bird ${i} x`).toBeCloseTo(frozen[i].x, 6)
          expect(after[i].y, `bird ${i} y`).toBeCloseTo(frozen[i].y, 6)
          expect(after[i].z, `bird ${i} z`).toBeCloseTo(frozen[i].z, 6)
          expect(after[i].rx, `bird ${i} rx`).toBe(frozen[i].rx)
          expect(after[i].ry, `bird ${i} ry`).toBe(frozen[i].ry)
          expect(after[i].rz, `bird ${i} rz`).toBe(frozen[i].rz)
          expect(after[i].bones, `bird ${i} bones`).toEqual(frozen[i].bones)
        }
      }
    } finally {
      sky.dispose()
    }
  })
})
