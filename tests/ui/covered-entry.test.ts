import { afterEach, expect, it, vi } from 'vitest'
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, type Object3D, PerspectiveCamera, Scene, error as rendererError } from 'three/webgpu'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { coverPose } from '../../src/core/coveredFleet'
import { guardDevice } from '../../src/core/deviceLoss'
import { params } from '../../shared/params'
import { publicPlanetIdentity } from '../../shared/publicPlanetNames'
import type { PublicRoomRow } from '../../shared/publicRooms'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { QualityController, vehicleShading } from '../../src/core/quality'
import { Game, MANUAL_PREPARE_HARD_MS, MANUAL_PREPARE_SOFT_MS, type CoveredWarm, type System } from '../../src/core/Game'
import { startupReportLines } from '../../src/core/diagnostics'
import { defaultReportTransport, setReportTransport } from '../../src/net/analytics'
import { ARCH_HOLD_SLICE_MS } from '../../src/world/arch/archTransit'
import { HoldPipelines } from '../../src/world/arch/holdPipelines'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { WaterfallMist } from '../../src/world/water/mist'
import { worldName } from '../../src/world/worldName'
import { Shell } from '../../src/ui/Shell'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'

function loadingAudio() {
  const release = vi.fn()
  return { release, holdLoadingAudio: vi.fn((_options?: { descentSeconds?: number }) => release), cutLoadingFade: vi.fn(),
    roomArrival: vi.fn((reveal: () => void) => reveal()) }
}

function entry(systems: System[], gpuDone: () => Promise<void>) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const progress = { setAttribute: vi.fn(), remove: vi.fn(), textContent: '' }
  vi.stubGlobal('document', { createElement: () => progress })
  const render = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    systems, scene: new Scene(), canvas: { style: {} }, renderer: { render, backend: { device: { queue: { onSubmittedWorkDone: gpuDone } } } },
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game, element: { append: vi.fn() }, overlay: {}, waitForEntryWorld: async () => {},
    audio: loadingAudio(), closeMenu: vi.fn(), showHelp: vi.fn(),
  })
  const entering = shell.enterWithoutFlight()
  return { shell, render, entering, progress }
}

function entryReports() {
  const sent: Record<string, unknown>[] = []
  vi.stubGlobal('navigator', { webdriver: false, userAgent: 'Chrome', maxTouchPoints: 0 })
  setReportTransport(body => { sent.push(JSON.parse(body)) })
  return sent
}

afterEach(() => { setReportTransport(defaultReportTransport); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

function flight() {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  const page = { hidden: false, getElementById: () => null }
  vi.stubGlobal('document', page)
  const input = new EventTarget()
  vi.stubGlobal('addEventListener', input.addEventListener.bind(input))
  const galaxy = Object.assign(Object.create(Galaxy.prototype), {
    active: true, gl: { isContextLost: () => false }, options: { worlds: [{ id: 'desert' }] },
    setSurfaceWorld: vi.fn(), choose: vi.fn(), lookOf: vi.fn(), present: { now: 600 }, target: [0, 0, 0],
    startReturn: vi.fn(),
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game: { holdDraws: false }, ground: { staged: false }, overlay: Object.assign(new EventTarget(), { inert: false, style: { removeProperty: vi.fn() } }),
    audio: loadingAudio(), element: { classList: { add: vi.fn(), remove: vi.fn() } }, galaxy, abort: new AbortController(),
    descentPose: vi.fn(() => vi.fn()), waitForEntryWorld: vi.fn(async () => {}),
    warmEntryGraphics: vi.fn(async () => {}), releaseCursor: vi.fn(), closeMenu: vi.fn(), showHelp: vi.fn(),
  })
  return { shell, galaxy, page, input }
}

it.each([false, true])('warms the canyon flight over the same spot it reveals (connected %s)', async connected => {
  const { shell, galaxy } = flight()
  vi.spyOn(galaxy, 'descend').mockResolvedValue(true)
  const camera = shell.game.camera = new PerspectiveCamera()
  const start = { position: camera.position.clone().set(4, 125, -298), heading: 1 }
  const x = start.position.x + (connected ? 8 : 0)
  let placed = false
  shell.canyonArrival = () => start
  shell.sessionNet = () => ({ connected })
  shell.waitForEntryWorld = async () => { placed = connected }
  shell.onPrepareWorldArrival = () => { placed = true }
  shell.arrivalVehicle = () => placed ? { x, z: -298, heading: 1, altitude: 1 } : { x: -340, z: -887, heading: 0, altitude: 1 }
  shell.ground.heightAt = () => 124
  shell.cinematic = { clearCinematicPose: vi.fn(), setCinematicPose: vi.fn() }
  delete shell.descentPose
  const covered = camera.position.clone()
  shell.warmEntryGraphics = async () => {
    covered.copy(camera.position)
    expect(shell.game.arrivalView?.top).toEqual(covered)
  }
  const entering = shell.descent('ares', () => { shell.started = true })
  await vi.runAllTimersAsync()
  await entering
  expect(covered).toEqual(camera.position)
  expect(covered.x).toBeGreaterThan(x)
  expect(shell.game.arrivalView).toBeUndefined()
})

it('gives a deferred cinematic flight the first loading hold for its warp', async () => {
  const { shell, galaxy } = flight()
  const descend = vi.spyOn(galaxy, 'descend').mockResolvedValue(true)
  const releasePending = vi.fn()
  const releaseFlight = vi.fn()
  let flightReleased = false
  shell.audio.holdLoadingAudio.mockImplementation((options?: { descentSeconds?: number }) => {
    expect.soft(releasePending).toHaveBeenCalledOnce()
    expect.soft(options?.descentSeconds).toBeGreaterThan(0)
    return () => {
      if (flightReleased) return
      flightReleased = true
      releaseFlight()
    }
  })
  shell.onWorldArrival = vi.fn()
  let arriving!: Promise<void>
  shell.resumeDeferredEntry(() => { arriving = shell.descent('desert', () => { shell.started = true }) }, releasePending)
  await vi.runAllTimersAsync()
  await arriving
  expect(releasePending).toHaveBeenCalledOnce()
  expect(shell.audio.holdLoadingAudio).toHaveBeenCalledOnce()
  expect(descend).toHaveBeenCalledOnce()
  expect(releaseFlight).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
})

it('releases the pending physics hold when the deferred callback throws before entry', () => {
  const { shell } = flight()
  const releasePending = vi.fn()
  const fail = () => { throw new Error('Entry failed') }
  expect(() => shell.resumeDeferredEntry(fail, releasePending)).toThrow('Entry failed')
  expect(releasePending).toHaveBeenCalledOnce()
  expect(shell.audio.holdLoadingAudio).not.toHaveBeenCalled()
})

it('keeps the galaxy pan free of world building and holds the cloud through the last warm draw, even on skip', async () => {
  const { shell, galaxy, input, page } = flight()
  const dive = vi.spyOn(galaxy, 'descend')
  shell.onPrepareWorldArrival = vi.fn(() => expect.soft(shell.audio.release).not.toHaveBeenCalled())
  shell.onWorldArrival = vi.fn(() => expect.soft(shell.audio.release).toHaveBeenCalledOnce())
  let warmed!: () => void
  shell.warmEntryGraphics.mockImplementation(() => new Promise<void>(resolve => { warmed = resolve }))
  const build = vi.fn(() => { shell.started = true; expect.soft(shell.ground.staged).toBe(true) })
  const arriving = shell.descent('desert', build)
  await shell.descent('desert', build)
  expect(shell.audio.holdLoadingAudio).toHaveBeenCalledOnce()
  expect(shell.audio.holdLoadingAudio.mock.invocationCallOrder[0]).toBeLessThan(dive.mock.invocationCallOrder[0])
  expect(shell.game.holdDraws).toBe(true)
  // A slow or hidden tab can exceed the old four-second deadline without drawing the cloud.
  await vi.advanceTimersByTimeAsync(5000)
  expect(build).not.toHaveBeenCalled()
  expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
  expect(shell.descentPose).not.toHaveBeenCalled()
  input.dispatchEvent(new Event('pointerdown'))
  expect(galaxy.flight.start + galaxy.flight.duration).toBe(galaxy.present.now)
  galaxy.flightDone = true
  galaxy.afterDiveDraw()
  page.hidden = true
  await vi.advanceTimersByTimeAsync(16)
  expect(build).not.toHaveBeenCalled()
  page.hidden = false
  galaxy.afterDiveDraw()
  expect(build).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(16)
  expect(build).toHaveBeenCalledOnce()
  expect(galaxy.setSurfaceWorld).toHaveBeenCalledWith('desert')
  expect(shell.waitForEntryWorld).toHaveBeenCalledOnce()
  expect(shell.warmEntryGraphics).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(true)
  expect(shell.overlay.style.opacity).toBeUndefined()
  expect(shell.audio.release).not.toHaveBeenCalled()
  warmed()
  await vi.runAllTimersAsync()
  await arriving
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
  expect(shell.audio.roomArrival).not.toHaveBeenCalled()
})

it('returns a cancelled world switch to a usable lobby without preparing or revealing the destination', async () => {
  const { shell, galaxy } = flight()
  shell.started = true
  const build = vi.fn()
  const arriving = shell.descent('desert', build)
  galaxy.flightDone = true
  galaxy.afterDiveDraw()
  galaxy.home()
  await arriving
  await vi.runAllTimersAsync()
  expect(build).not.toHaveBeenCalled()
  expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
  expect(shell.warmEntryGraphics).not.toHaveBeenCalled()
  expect(shell.closeMenu).not.toHaveBeenCalled()
  expect(shell.game.holdDraws || shell.overlay.inert || shell.dropping).toBe(false)
  expect(shell.audio.release).toHaveBeenCalledOnce()
})

it('stops drawing the galaxy once it has faded out over the world, and draws it again for the lobby (#904)', async () => {
  const { shell, galaxy, page } = flight()
  // As the real loop: one frame asks for the next while anything of it could be seen.
  let frames = 0
  galaxy.loop = () => { if (!galaxy.drawn) return; frames++; galaxy.frame = requestAnimationFrame(galaxy.loop) }
  galaxy.present = { now: 600, resume: vi.fn() }
  vi.spyOn(galaxy, 'descend').mockImplementation(async () => { galaxy.diving = true; return true })
  const drawnIn = async (ms: number) => { const before = frames; await vi.advanceTimersByTimeAsync(ms); return frames - before }
  const faded = (target: EventTarget, propertyName: string) => target.dispatchEvent(Object.assign(new Event('transitionend'), { propertyName }))
  galaxy.loop()
  // The fall is interrupted just after the fade.
  let interrupted = false
  shell.descentPose = vi.fn(() => () => { if (interrupted) throw new Error('interrupted') })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  shell.say = vi.fn()
  const arriving = shell.descent('desert', () => true)
  await vi.advanceTimersByTimeAsync(300)
  expect(shell.overlay.style.opacity).toBe('0')
  expect(await drawnIn(160)).toBeGreaterThan(5)
  faded(shell.overlay, 'filter')
  expect(await drawnIn(160)).toBeGreaterThan(5)
  faded(shell.overlay, 'opacity')
  expect(await drawnIn(320)).toBe(0)
  // Nothing else may start it while it cannot be seen: a resize or a return to the tab calls the loop itself.
  galaxy.loop(); page.hidden = true; galaxy.loop(); page.hidden = false; galaxy.loop()
  expect(await drawnIn(160)).toBe(0)
  interrupted = true
  await vi.advanceTimersByTimeAsync(16)
  await arriving
  // Shell called home(): the lobby is back, on one loop only, and its clocks do not jump.
  expect(shell.overlay.inert).toBe(false)
  expect(galaxy.present.resume).toHaveBeenCalledOnce()
  const back = await drawnIn(160)
  expect(back).toBeGreaterThan(5)
  expect(back).toBeLessThanOrEqual(11)
  // A late event of the old fade must not switch the lobby off.
  faded(shell.overlay, 'opacity')
  expect(await drawnIn(160)).toBeGreaterThan(5)
})

it('keeps the streaks moving into the phone fade, holds the faint tail and releases it on interruption', async () => {
  const { shell, galaxy, page } = flight()
  vi.stubGlobal('navigator', { userAgent: 'Android 12 Mobile' })
  galaxy.present = { now: 600, resume: vi.fn() }
  let interrupted = false
  vi.spyOn(galaxy, 'descend').mockImplementation(async () => { galaxy.diving = true; return true })
  shell.descentPose = vi.fn(() => () => { if (interrupted) throw new Error('interrupted') })
  shell.say = vi.fn()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const arriving = shell.descent('desert', () => true)
  await vi.advanceTimersByTimeAsync(32)
  expect(shell.overlay.style.opacity).toBe('0')
  const now = performance.now()
  expect([0, 16, 32, 48].map(ms => galaxy.holdFadeFrame(now + ms))).toEqual([true, false, true, false])
  page.hidden = true
  await vi.advanceTimersByTimeAsync(380)
  page.hidden = false
  expect(galaxy.holdFadeFrame(performance.now())).toBe(true)
  expect(galaxy.holdFadeFrame(performance.now() + 16)).toBe(true)
  interrupted = true
  await vi.advanceTimersByTimeAsync(16)
  await arriving
  expect(galaxy.drawn).toBe(true)
  expect(galaxy.holdFadeFrame(performance.now())).toBe(false)
})

it('draws the galaxy again for the next flight, in or out (#904)', () => {
  for (const go of ['descend', 'ascend', 'home'] as const) {
    const { galaxy } = flight()
    galaxy.present = { now: 600, resume: vi.fn() }
    galaxy.loop = vi.fn(); galaxy.diving = true
    galaxy.fadeOverWorld(600)
    galaxy.restUnseen()
    expect(galaxy.drawn, go).toBe(false)
    if (go === 'home') galaxy.home(); else galaxy[go]('no such world')
    expect(galaxy.drawn, go).toBe(true)
    expect(galaxy.holdFadeFrame(performance.now() + 1000), go).toBe(false)
  }
  // Only a galaxy that has flown down to a world rests: the lobby never does.
  const { galaxy } = flight()
  galaxy.restUnseen()
  expect(galaxy.drawn).toBe(true)
})

it('takes gesture-only input immediately and joins from the lobby form once the flight is covered', () => {
  const { shell } = flight()
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  Object.assign(shell, { menuVisible: true, stopAttract: vi.fn(), requestEntryCursor: vi.fn(), unlockAudio: vi.fn(),
    begin: vi.fn(), onPlay: vi.fn(), descent: vi.fn() })
  shell.play(true, false, 'desert')
  expect(shell.requestEntryCursor).toHaveBeenCalledOnce()
  expect(shell.unlockAudio).toHaveBeenCalledOnce()
  expect(shell.begin).not.toHaveBeenCalled()
  expect(shell.onPlay).not.toHaveBeenCalled()
  const [destination, covered] = shell.descent.mock.calls[0]
  expect(destination).toBe('desert')
  covered()
  expect(shell.begin).toHaveBeenCalledOnce()
  expect(shell.onPlay).toHaveBeenCalledWith({ automatic: false })
})

it('uses the covered entry when returning after Exit World', () => {
  const { shell } = flight()
  const closeMenu = Shell.prototype.closeMenu.bind(shell)
  Object.assign(shell, { started: true, leftWorld: true, sessionNet: () => undefined, enterWithoutFlight: vi.fn() })
  closeMenu()
  expect(shell.enterWithoutFlight).toHaveBeenCalledOnce()
})

it('waits for the room to finish choosing a spot before revealing a deliberate revisit', async () => {
  const { shell } = flight()
  const net = { returnToWorld: vi.fn(), connected: false, arrivalPlacementPending: true, joinStatus: '' }
  Object.assign(shell, { leftWorld: true, sessionNet: () => net })
  const ready = vi.fn()
  const waiting = Shell.prototype['waitForEntryWorld'].call(shell).then(ready)
  expect(net.returnToWorld).toHaveBeenCalledWith(true)
  net.connected = true
  await vi.advanceTimersByTimeAsync(32)
  expect(ready).not.toHaveBeenCalled()
  net.arrivalPlacementPending = false
  await vi.advanceTimersByTimeAsync(32)
  await waiting
  expect(ready).toHaveBeenCalledOnce()
})

it('retires saved pose and marks leftWorld on ejection so returning spawns fresh', () => {
  const { shell } = flight()
  const onLeaveWorld = vi.fn(), ascent = vi.fn(async () => {}), showRoomNotice = vi.fn(), close = vi.fn()
  Object.assign(shell, {
    started: true, leftWorld: false, onLeaveWorld, ascent, showRoomNotice,
    playerPanel: { close },
  })
  Shell.prototype.ejected.call(shell, 'Host', 'none', null)
  expect(shell.leftWorld).toBe(true)
  expect(onLeaveWorld).toHaveBeenCalledOnce()
  expect(ascent).toHaveBeenCalledOnce()
  expect(showRoomNotice).toHaveBeenCalledWith('You were ejected from this world by Host. You can go back in any time.', [], true)
})

// #988: a guest ejected while paused came back to the pause screen over the lobby, and a reason that had
// been shown for 20 seconds while nobody was looking.
it('ends the pause of an ejected player before the lobby opens', () => {
  const { shell } = flight()
  const order: string[] = []
  Object.assign(shell, {
    started: true, userPaused: true, pauseControl: { resume: (by: string) => order.push(`resume ${by}`) },
    onLeaveWorld: vi.fn(), ascent: vi.fn(async () => { order.push('ascent') }), showRoomNotice: vi.fn(), playerPanel: { close: vi.fn() },
  })
  Shell.prototype.ejected.call(shell, 'Host', 'none', null)
  expect(order).toEqual(['resume user', 'ascent'])
})

it('keeps the ejected notice up until the player is back to read it', () => {
  vi.useFakeTimers()
  const win = new EventTarget(), notice = { hidden: true, setAttribute() {}, replaceChildren() {}, append() {}, parentElement: null }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', { createElement: () => ({}) })
  const shell = Object.assign(Object.create(Shell.prototype), { roomNotice: notice, bottomStack: { append() {} }, element: { classList: { add() {}, remove() {} } } }) as unknown as Shell
  shell.showRoomNotice('You were ejected.', [], true)
  vi.advanceTimersByTime(600_000)
  expect(notice.hidden).toBe(false)
  win.dispatchEvent(new Event('pointermove'))
  vi.advanceTimersByTime(1000)
  expect(notice.hidden).toBe(false)
  vi.advanceTimersByTime(600_000)
  expect(notice.hidden).toBe(true)
})

it('keeps the default Alpine row title after entering a generated room', () => {
  const alpine = { id: 'alpine', recipe: 'alpine', label: 'Alpine', seed: canonicalSeed('alpine'), nameSeed: canonicalNameSeed('alpine') }
  const shell = { galaxyWorlds: [alpine], previews: { get: () => ({ seed: 7456, nameSeed: 6789 }) } } as unknown as Shell
  const name = (room: PublicRoomRow) => Shell.prototype['publicPlanetName'].call(shell, room)
  const anchor: PublicRoomRow = {
    recipeId: 'alpine', room: 'public-alpine', slot: 1,
    players: 1, active: 1, held: 0, capacity: 12, joinable: true,
  }
  const canonicalTitle = worldName(6789, 7456)
  const generatedSeeds = { seed: 42318, nameSeed: 88432 }
  const generatedTitle = worldName(generatedSeeds.nameSeed, generatedSeeds.seed)
  const generated: PublicRoomRow = {
    ...anchor, room: 'public-alpine#1025~1c9095e2-dc2d-4a40-ad0c-ec3f90cd611c', slot: 1025, name: generatedTitle,
  }
  expect(generatedTitle).not.toBe(canonicalTitle)
  expect([name(anchor), name(generated)]).toEqual([canonicalTitle, generatedTitle])
  // The lobby globe inherits these seeds from the generated room even after Leave World.
  Object.assign(alpine, generatedSeeds)
  expect([name(anchor), name(generated)]).toEqual([canonicalTitle, generatedTitle])
  expect(name({ ...anchor, room: 'public-alpine#2', slot: 2 })).toBe(publicPlanetIdentity('alpine', 2)!.name)
})

it.each([false, true])('keeps deferred direct entry muted and only cues a manual join (automatic: %s)', async automatic => {
  const { shell } = flight()
  let holds = 0
  shell.audio.holdLoadingAudio = () => { holds++; return () => { holds-- } }
  shell.audio.roomArrival.mockImplementation((reveal: () => void) => { expect.soft(holds).toBe(0); reveal() })
  const sessionNet = vi.fn(() => ({ connected: true, arrivalPlacementPending: false, joinStatus: '' }))
  Object.assign(shell, {
    menuVisible: true, closeMenu: () => { shell.menuVisible = false },
    stopAttract: vi.fn(), unlockAudio: vi.fn(), requestEntryCursor: vi.fn(),
    begin: () => { shell.started = true }, sessionNet,
    onPlay: () => {
      expect(holds).toBe(2)
      expect(shell.game.holdDraws || shell.ground.staged).toBe(false)
    },
    onPrepareWorldArrival: vi.fn(() => expect.soft(holds).toBe(1)),
    onWorldArrival: vi.fn(() => expect.soft(holds).toBe(0)),
  })
  const releasePending = shell.audio.holdLoadingAudio()
  shell.resumeDeferredEntry(() => shell.play(false, automatic, 'desert'), releasePending)
  expect(holds).toBe(1)
  expect(shell.game.holdDraws).toBe(true)
  await vi.runAllTimersAsync()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
  if (automatic) {
    expect(sessionNet).not.toHaveBeenCalled()
    expect(shell.audio.roomArrival).not.toHaveBeenCalled()
  } else expect(shell.audio.roomArrival).toHaveBeenCalledOnce()
})

it('reveals the fallback without a room arrival cue when a network join times out without a refusal', async () => {
  const { shell } = flight()
  Object.assign(shell, {
    started: true, menuVisible: true, closeMenu: () => { shell.menuVisible = false },
    sessionNet: () => ({ connected: false, arrivalPlacementPending: false, joinStatus: '' }),
    onWorldArrival: vi.fn(),
  })
  await shell.enterWithoutFlight()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
  expect(shell.audio.roomArrival).not.toHaveBeenCalled()
})

it('holds input and stages a changed world until its destination draws are ready', async () => {
  let ready!: () => void, warmed!: () => void
  const ground = { staged: false }
  const closeMenu = vi.fn()
  const shell = Object.assign(Object.create(Shell.prototype), {
    ground, audio: loadingAudio(), game: { holdDraws: false }, overlay: { inert: false }, closeMenu, showHelp: vi.fn(),
    waitForEntryWorld: () => new Promise<void>(resolve => { ready = resolve }),
    warmEntryGraphics: vi.fn(() => new Promise<void>(resolve => { warmed = resolve })),
  })
  const apply = vi.fn(() => {
    expect.soft(shell.audio.holdLoadingAudio).toHaveBeenCalledOnce()
    expect.soft(shell.audio.release).not.toHaveBeenCalled()
    expect.soft(ground.staged).toBe(true)
    expect.soft(shell.game.holdDraws && shell.overlay.inert).toBe(true)
  })
  const entering = shell.enterWithoutFlight(apply)
  await shell.enterWithoutFlight(apply)
  expect(apply).toHaveBeenCalledOnce()
  expect(shell.warmEntryGraphics).not.toHaveBeenCalled()
  ready()
  await Promise.resolve()
  expect(shell.warmEntryGraphics).toHaveBeenCalledOnce()
  expect(closeMenu).not.toHaveBeenCalled()
  shell.onPrepareWorldArrival = vi.fn(() => expect.soft(shell.audio.release).not.toHaveBeenCalled())
  shell.onWorldArrival = vi.fn(() => expect.soft(shell.audio.release).toHaveBeenCalledOnce())
  warmed()
  await entering
  expect(ground.staged).toBe(false)
  expect(shell.game.holdDraws).toBe(false)
  expect(closeMenu).toHaveBeenCalledOnce()
  expect(shell.onPrepareWorldArrival).toHaveBeenCalledOnce()
  expect(shell.onWorldArrival).toHaveBeenCalledOnce()
})

it('opens play when GPU completion never arrives, even after a system fails', async () => {
  const sent = entryReports()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const laterSystem = vi.fn(async () => {})
  const gpuDone = vi.fn(() => new Promise<void>(() => {}))
  const { shell, entering, progress } = entry([
    { warmCovered: async () => { throw new Error('broken effect') } },
    { warmCovered: laterSystem },
  ], gpuDone)
  shell.game.backend = 'webgpu'
  await vi.advanceTimersByTimeAsync(2100)
  await entering
  expect(sent).toEqual([expect.objectContaining({ kind: 'entry_giveup', backend: 'webgpu' })])
  expect(gpuDone).toHaveBeenCalledOnce()
  expect(laterSystem).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(progress.remove).toHaveBeenCalledOnce()
  expect(startupReportLines().join('\n')).toMatch(/GPU completion timed out/)
  expect(startupReportLines().join('\n')).toMatch(/System warm-up failed/)
})

it('opens play after preparation stalls and prevents a late system from drawing', async () => {
  const sent = entryReports()
  let resume!: () => void
  const waiting = new Promise<void>(resolve => { resume = resolve })
  const { shell, render, entering } = entry([{
    async warmCovered(warm: CoveredWarm) { await waiting; warm.draw() },
  }], async () => {})
  shell.game.backend = 'webgpu'
  // The stall deadline restarts on progress. Elapsed time also includes the work before the stall.
  const start = performance.now()
  const elapsed = entering.then(() => performance.now() - start)
  await vi.advanceTimersByTimeAsync(16_000)
  const duration = await elapsed
  expect(duration).toBeGreaterThanOrEqual(15_000)
  expect(sent).toEqual([expect.objectContaining({ kind: 'entry_giveup', attempt: Math.ceil(duration / 1000) })])
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  const calls = render.mock.calls.length
  resume()
  await vi.advanceTimersByTimeAsync(5)
  expect(render).toHaveBeenCalledTimes(calls)
  expect(startupReportLines().join('\n')).toMatch(/Entry warm-up timed out/)
})

// Environment draws the sun's shadow maps in the dark for exactly these draws (night-lighting-pacing-808.test.ts).
it.each(['finishes', 'stalls'] as const)('says every covered draw only prepares, and stops saying so when the entry %s (#1046)', async (end) => {
  const preparing: boolean[] = []
  const { shell, render, entering } = entry([{
    prepareWorldDraw: () => { preparing.push(!!shell.game.preparingDraws) },
    warmCovered(warm: CoveredWarm) {
      warm.draw()
      return end === 'stalls' ? new Promise<void>(() => {}) : Promise.resolve()
    },
  }], async () => {})
  expect(!!shell.game.preparingDraws).toBe(false)
  await vi.advanceTimersByTimeAsync(16_000)
  await entering
  expect(render).toHaveBeenCalled()
  expect(preparing.length).toBeGreaterThan(0)
  expect(preparing).not.toContain(false)
  expect(!!shell.game.preparingDraws).toBe(false)
  if (end === 'stalls') expect(startupReportLines().join('\n')).toMatch(/Entry warm-up timed out/)
})

it('draws distant waterfall mist through the main camera chain before a pinned entry can time out', async () => {
  let mist: WaterfallMist
  const { shell, entering } = entry([{
    drawEntryMist: draw => mist.drawCovered(draw),
    warmCovered: () => new Promise<void>(() => {}),
  }], async () => {})
  const game = shell.game
  game.camera = new PerspectiveCamera()
  game.quality = { governor: { auto: false, level: 4 } }
  mist = new WaterfallMist(game.scene)
  mist.set([{ x: 500, y: 0, z: 500, height: 12 }], 2048)
  mist.update(0, 0, 0)
  const plume = mist.coveredMesh!
  const other = new Mesh()
  game.scene.add(other)
  const draws: boolean[] = []
  game.postChain = { render: (_renderer: unknown, scene: Scene, camera: PerspectiveCamera) => {
    draws.push(game.holdDraws && scene === game.scene && camera === game.camera && plume.visible && other.layers.mask === 0)
  } }
  await vi.advanceTimersByTimeAsync(16_000)
  await entering
  expect(draws[0]).toBe(true)
  expect(plume.visible).toBe(false)
  expect(other.layers.mask).toBe(1)
  expect(game.holdDraws).toBe(false)
  mist.clear()
})

it('builds the hidden mist of a world without falls together with the world, not in a draw before it (#1477)', async () => {
  const mist: { made?: WaterfallMist } = {}
  const { shell, entering } = entry([{
    drawEntryMist: draw => mist.made!.drawCovered(draw),
    precompileMeshes: () => [mist.made!.coveredMesh!],
  }], async () => {})
  const game = shell.game
  game.camera = new PerspectiveCamera()
  mist.made = new WaterfallMist(game.scene)
  mist.made.set([], 2048)
  mist.made.update(0, 0, 0)
  const puff = mist.made.coveredMesh!, other = new Mesh()
  game.scene.add(other)
  const draws: { puff: boolean; world: boolean; covered: boolean }[] = []
  game.postChain = { render: () => { draws.push({ puff: puff.visible, world: other.layers.mask !== 0, covered: !!game.holdDraws }) } }
  await vi.advanceTimersByTimeAsync(16_000)
  await entering
  expect(draws.length).toBeGreaterThan(0)
  expect(draws.every(draw => draw.world), 'no draw leaves the world out').toBe(true)
  expect(draws.some(draw => draw.puff && draw.covered), 'its shaders are built under the cover').toBe(true)
  expect(puff.visible).toBe(false)
  mist.made.clear()
})

it('keeps a slow WebGL discovery and confirmation covered while both advance', async () => {
  const sent = entryReports()
  vi.useFakeTimers()
  const pause = () => new Promise<void>(resolve => setTimeout(resolve, 8_000))
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [],
    backend: 'webgl', renderer: {}, quality: { governor: { level: 3 } },
    warmEntry: async (_signal: AbortSignal, _deadline: () => number, progress: (label: string) => void) => {
      for (let i = 0; i < 6; i++) {
        await pause()
        progress('Preparing vehicles')
      }
      return true
    },
  })
  const finished = vi.fn()
  const run = game.precompile().then(finished)
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 1)
  expect(finished).not.toHaveBeenCalled()
  await vi.runAllTimersAsync()
  await run
  expect(game.incompleteEntryLevel).toBeUndefined()
  expect(sent).toEqual([expect.objectContaining({ kind: 'entry_done', attempt: 48, backend: 'webgl2' })])
})

it('finishes progressing vehicle poses before starting the separate scenery budget', async () => {
  const seen: string[] = [], vehicle = new Mesh()
  const { entering } = entry([{
    warmInLobby: true,
    async warmEntryFleet(warm) {
      for (const kind of ['buggy', 'jet', 'hovercraft']) {
        await warm.yieldFrame(kind)
        await new Promise(resolve => setTimeout(resolve, 8_000))
        warm.draw(kind, vehicle, 'bot:' + kind)
        seen.push(kind)
      }
    },
    async warmCovered(warm) {
      for (let i = 0; i < 3; i++) {
        await warm.yieldFrame('Remaining vehicle pose')
        await new Promise(resolve => setTimeout(resolve, 8_000))
        warm.draw('jet', vehicle, 'bot:jet:' + i)
        seen.push('pose')
      }
    },
  }, { async warmCovered() { seen.push('scenery') } }], async () => {})
  await vi.runAllTimersAsync()
  await entering
  expect(seen).toEqual(['buggy', 'jet', 'hovercraft', 'pose', 'pose', 'pose', 'scenery'])
})

it('establishes the world once before selected poses and keeps its scenery and screen effects out of each pose', async () => {
  const actor = new Mesh(), terrain = new Mesh(), calls: string[] = []
  let inPose = false
  const worldWork = vi.fn(() => { expect.soft(inPose).toBe(false) })
  const { shell, entering } = entry([{
    prepareCoveredDraw: worldWork, prepareWorldDraw: worldWork,
  }, {
    warmInLobby: true,
    async warmCovered(warm) {
      for (const kind of ['buggy', 'hovercraft', 'jet']) {
        await warm.yieldFrame(kind)
        inPose = true
        try { warm.draw(kind, actor, kind) } finally { inPose = false }
      }
    },
  }], async () => {})
  const game = shell.game
  game.scene.add(terrain, actor)
  game.postChain = {
    render() {
      expect(inPose).toBe(false)
      calls.push('world')
    },
    drawCoveredVehicle(renderer: object, scene: Scene) {
      expect(renderer).toBe(game.renderer)
      expect(scene).toBe(game.scene)
      expect(terrain.layers.mask).toBe(0)
      expect(actor.layers.mask).not.toBe(0)
      calls.push('vehicle')
      return true
    },
  }
  await vi.runAllTimersAsync()
  await entering
  expect(calls.slice(0, 4)).toEqual(['world', 'vehicle', 'vehicle', 'vehicle'])
  expect(calls.slice(4)).toContain('world')
  expect(terrain.layers.mask).toBe(1)
  expect(worldWork).toHaveBeenCalled()
})

it('prepares the entry preset again before revealing a manual return to an unfinished fleet', async () => {
  vi.useFakeTimers()
  const level = 2
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [],
    renderer: {},
    quality: { governor: { level }, getQualityState: () => ({ level, overrides: {}, rung: 0, easing: null }) },
    warmEntry: () => new Promise<void>(() => {}),
  })
  const entry = game.precompile()
  await vi.runAllTimersAsync()
  await entry
  expect(game.manualQualityReady(level)).toBe(false)
  game.warmEntry = async () => {}
  await game.precompile()
  expect(game.manualQualityReady(level)).toBe(true)
})

it('ends covered entry and reports one loss when its pending pipelines reject', async () => {
  const reload = vi.fn(), errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const device = {
    lost: new Promise(() => {}), popErrorScope: async () => null,
    createRenderPipelineAsync: async () => { throw new Error('A valid external Instance reference no longer exists') },
  }
  const { shell, entering } = entry([{
    async warmCovered() {
      await Promise.all([1, 2, 3].map(async id => {
        try { await device.createRenderPipelineAsync() }
        catch (err) { rendererError(`WebGPURenderer: Async render pipeline creation failed (${id}): ${(err as Error).message}`) }
      }))
    },
  }], () => new Promise<void>(() => {}))
  const renderer = shell.game.renderer
  Object.assign(renderer.backend.device, device)
  renderer.onDeviceLost = reload
  guardDevice(renderer)
  // Submit through the same guarded device used by the renderer.
  device.createRenderPipelineAsync = renderer.backend.device.createRenderPipelineAsync
  await vi.advanceTimersByTimeAsync(15_001)
  await entering
  expect(reload).toHaveBeenCalledOnce()
  expect(shell.game.holdDraws).toBe(false)
  expect(shell.closeMenu).toHaveBeenCalledOnce()
  expect(errors).not.toHaveBeenCalled()
  expect(warnings.mock.calls.filter(([line]) => String(line).includes('outstanding render pipelines'))).toHaveLength(1)
})

it.each(['complete', 'missing', 'throw', 'preset'])('covers both Jet gear states and the other bot before reveal (%s)', async outcome => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  if (outcome === 'throw') vi.spyOn(console, 'warn').mockImplementation(() => {})
  const scene = new Scene(), jet = new Mesh(), buggy = new Mesh(), gear = new MeshBasicMaterial()
  const original = jet.material
  const poses = [['up', jet, original], ['down', jet, gear], ['buggy', buggy, buggy.material]] as const
  const confirmed = new Set<string>(), individual = new Set<string>()
  let grouped = false, leaked = false
  const bots: System = {
    drawReliefFleet() {},
    async warmClimbLooks(warm) {
      leaked ||= scene.children.length !== 0 || jet.material !== original
      for (const [key, actor, material] of poses) {
        coverPose(warm, key, actor, draw => {
          const saved = actor.material
          actor.material = material
          scene.add(actor)
          try { draw(undefined, actor, key) }
          finally { actor.removeFromParent(); actor.material = saved }
        })
      }
    },
  }
  const stats = { render: { drawCalls: 0 } }
  const backend = { parallel: true, createRenderPipeline() {}, draw(row: { key: string }, info: typeof stats) {
    if (outcome === 'missing' && row.key === 'buggy') return
    confirmed.add(row.key)
    info.render.drawCalls++
  } }
  const renderer = { backend, _nodes: { nodeFrame: { frameId: 0 } }, render() {
    if (scene.children.length > 1) {
      grouped = true
      if (outcome === 'throw') throw new Error('interrupted bot draw')
    }
    for (const [key, object, material] of poses) {
      if (object.parent !== scene || object.material !== material) continue
      if (scene.children.length === 1) individual.add(key)
      const row = { key, scene, object, material, geometry: object.geometry, pipeline: {} }
      backend.draw(row, stats)
    }
  } }
  const game = Object.assign(Object.create(Game.prototype), {
    scene, renderer, systems: [bots],
    quality: { governor: { level: 2 }, holdLevel: () => () => false, settleCoveredPostBudget() {}, takePixelRatio() {} },
  })
  const shading = outcome !== 'preset'
  const change = game.prepareManualQuality(() => {}, new AbortController().signal, undefined, false, shading ? vi.fn() : undefined)
  await vi.advanceTimersByTimeAsync(30)
  await change
  expect(grouped).toBe(shading)
  expect(outcome === 'complete' ? confirmed : individual).toEqual(new Set(poses.map(([key]) => key)))
  expect(leaked).toBe(false)
  expect(scene.children).toEqual([])
  expect(jet.material).toBe(original)
})

it.each(['dispose', 'deadline'])('releases a cold manual change on %s and prevents a late draw', async reason => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let resume!: () => void
  const stalled = new Promise<void>(resolve => { resume = resolve })
  const draw = vi.fn()
  const game = Object.assign(Object.create(Game.prototype), {
    quality: { governor: { level: 3 }, holdLevel: () => () => false, settleCoveredPostBudget: vi.fn() },
    warmVisibleQuality: async (signal: AbortSignal) => { await stalled; signal.throwIfAborted(); draw() },
  })
  const apply = vi.fn()
  const stop = new AbortController()
  const change = game.prepareManualQuality(apply, stop.signal)
  expect(apply).not.toHaveBeenCalled()
  expect(game.applyingQuality).toBe(true)
  await vi.advanceTimersByTimeAsync(10)
  if (reason === 'dispose') stop.abort()
  else await vi.advanceTimersByTimeAsync(15000)
  await change
  expect(apply).toHaveBeenCalledOnce()
  expect(game.applyingQuality).toBe(false)
  resume()
  await vi.advanceTimersByTimeAsync(1)
  expect(draw).not.toHaveBeenCalled()
})

/** A Game with only what prepareManualQuality touches, its warm held until released. */
function slowManualChange(start = (game: Game, apply: () => void) => game.prepareManualQuality(apply, new AbortController().signal)) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  // A draw stands for building the level's pipelines: none may happen once the change has returned.
  const draws: number[] = []
  let returned = false
  const late = () => draws.filter(at => at === 1).length
  const setLevel = vi.fn(), restoreLevel = vi.fn(() => true)
  const game = Object.assign(Object.create(Game.prototype), {
    quality: { governor: { level: 3 }, holdLevel: () => restoreLevel, settleCoveredPostBudget: vi.fn(), takePixelRatio: vi.fn(), setLevel },
    manualQualityFallbacks: 0,
    warmVisibleQuality: async (signal: AbortSignal) => { await held; signal.throwIfAborted(); draws.push(returned ? 1 : 0) },
  })
  const apply = vi.fn()
  const change = start(game, apply).then(() => { returned = true })
  return { game, apply, setLevel, restoreLevel, change, release, draws, late }
}

/** Queue edits as if an earlier change still held the veil, then drain the real shell queue. */
function slowPostChange(...edits: Array<(() => void) | undefined | { quality: QualityController; queue: () => void }>) {
  const shell = Object.create(Shell.prototype)
  const remove = vi.fn(), abort = new AbortController(), order: number[] = []
  const run = slowManualChange((game) => {
    vi.stubGlobal('document', { createElement: () => ({ append() {}, setAttribute() {}, remove }), removeEventListener() {} })
    Object.assign(shell, { game, started: true, abort, qualityVeil: {}, element: { append() {} }, syncThrottleBlock() {} })
    let next = 0
    const queue: QualityController['preparePostChange'] = (label, apply, rollback) => {
      const index = next++
      shell.queuePostChange(label, () => { order.push(index); apply() }, rollback)
    }
    for (const edit of edits) {
      if (typeof edit !== 'object') { queue('Updating graphics', () => {}, edit); continue }
      Object.assign(game, { quality: edit.quality })
      edit.quality.preparePostChange = queue
      edit.queue()
    }
    return shell.applyQualityBehindVeil()
  })
  return { ...run, shell, remove, abort, order }
}

it('keeps the previous vehicle look covered after a reset stalls and cancels the original draw', async () => {
  const c = new QualityController()
  const { id, min, max } = vehicleShading.def, original = vehicleShading.value
  const preset = c.getQualityState().preset[id]
  const tuned = preset === min ? max! : min!
  try {
    params.set(id, tuned)
    Object.assign(c, { overrides: { [id]: tuned } })
    let rollback: (() => void) | undefined
    c.preparePostChange = (_label, apply, undo) => { apply(); rollback = undo }
    c.clearOverride(id)
    expect(vehicleShading.value).toBe(preset)
    const { game, change, release, remove, draws, setLevel } = slowPostChange(rollback)
    await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
    expect(vehicleShading.value).toBe(tuned)
    expect(c.getQualityState().overrides[id]).toBe(tuned)
    expect(remove).not.toHaveBeenCalled()
    expect(game.applyingQuality).toBe(true)
    release()
    await vi.advanceTimersByTimeAsync(10)
    await change
    expect(draws).toEqual([0])
    expect(remove).toHaveBeenCalledOnce()
    expect(setLevel).not.toHaveBeenCalled()
    expect(game.manualQualityFallbacks).toBe(1)
  } finally { c.dispose(); params.set(id, original) }
})

it('ends a stalled shading recovery at its own deadline without resetting the preset', async () => {
  const rollback = vi.fn()
  const { game, change, release, remove, draws, setLevel } = slowPostChange(rollback)
  await vi.advanceTimersByTimeAsync(2 * MANUAL_PREPARE_HARD_MS + 10)
  expect(remove).toHaveBeenCalledOnce()
  await change
  expect(rollback).toHaveBeenCalledOnce()
  expect(setLevel).not.toHaveBeenCalled()
  expect(game.manualQualityFallbacks).toBe(2)
  release()
  await vi.advanceTimersByTimeAsync(10)
  expect(draws).toEqual([])
})

it.each([false, true])('keeps the newest coalesced shading when preparation stalls (edited again in flight: %s)', async inFlight => {
  const original = params.snapshot('client')
  // Construct before installing the fake frame clock so only preparation requests frames.
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('location', { search: '' })
  vi.stubGlobal('navigator', { userAgent: 'test', maxTouchPoints: 0 })
  const quality = new QualityController()
  try {
    quality.setAuto(!inFlight)
    if (inFlight) quality.setLevel(quality.getQualityState().level)
    const setLevel = vi.spyOn(quality, 'setLevel')
    const post = !params.get('post.on')!.value
    params.set('post.on', post)
    const { id, min, max } = vehicleShading.def
    const preset = vehicleShading.value, choice = preset === min ? max! : min!
    const { game, change, order, remove } = slowPostChange({ quality, queue() {
      params.set(id, choice)
      quality.clearOverride(id)
      expect(vehicleShading.value).toBe(preset)
      // Same value as the first edit, but a new choice after the reset.
      if (!inFlight) params.set(id, choice)
    } })
    await vi.advanceTimersByTimeAsync(10)
    expect(game.applyingQuality).toBe(true)
    expect(order).toEqual(inFlight ? [0, 1] : [0, 1, 2])
    if (inFlight) params.set(id, choice)
    const expected = quality.getQualityState()
    expect(expected).toMatchObject({ auto: !inFlight, pinned: inFlight, overrides: { [id]: choice, 'post.on': post } })
    await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS)
    expect(remove).not.toHaveBeenCalled()
    expect(game.manualQualityFallbacks).toBe(1)
    expect(order).toEqual([0, 1, 2])
    expect(quality.getQualityState()).toEqual(expected)
    await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS)
    expect(remove).toHaveBeenCalledOnce()
    await change
    expect(game.manualQualityFallbacks).toBe(2)
    expect(setLevel).not.toHaveBeenCalled()
    expect(vehicleShading.value).toBe(choice)
    expect(params.get('post.on')!.value).toBe(post)
    expect(quality.getQualityState()).toEqual(expected)
  } finally {
    quality.dispose()
    for (const [id, value] of Object.entries(original)) if (params.get(id)?.value !== value) params.set(id, value, 'preset')
  }
})

it('does not roll shading back or draw after cancellation', async () => {
  const rollback = vi.fn()
  const { game, abort, change, release, draws, setLevel } = slowPostChange(rollback)
  await vi.advanceTimersByTimeAsync(10)
  abort.abort()
  await change
  release()
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS)
  expect(draws).toEqual([])
  expect(game.manualQualityFallbacks).toBe(0)
  expect(rollback).not.toHaveBeenCalled()
  expect(setLevel).not.toHaveBeenCalled()
})

it.each([0, 1])('keeps the normal level fallback when mixed edit %i changes shading', async index => {
  const rollback = vi.fn()
  const { change, order, setLevel, restoreLevel } = slowPostChange(index === 0 ? rollback : undefined, index === 1 ? rollback : undefined)
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
  await change
  expect(order).toEqual([0, 1])
  expect(rollback).not.toHaveBeenCalled()
  expect(restoreLevel).toHaveBeenCalledOnce()
  expect(setLevel).not.toHaveBeenCalled()
})

it('keeps the veil past the soft deadline until a slow preparation finishes, building nothing after', async () => {
  const { game, apply, setLevel, change, release, draws, late } = slowManualChange()
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_SOFT_MS + 5000)
  expect(game.applyingQuality).toBe(true)
  release()
  await vi.advanceTimersByTimeAsync(10)
  await change
  expect(apply).toHaveBeenCalledOnce()
  expect(draws).toEqual([0])
  expect(setLevel).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(late()).toBe(0)
})

it('returns to the previous level at the hard bound, building nothing after', async () => {
  const { game, setLevel, restoreLevel, change, release, late } = slowManualChange()
  await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
  await change
  expect(game.applyingQuality).toBe(false)
  expect(restoreLevel).toHaveBeenCalledOnce()
  expect(setLevel).not.toHaveBeenCalled()
  expect(game.manualQualityFallbacks).toBe(1)
  release()
  await vi.advanceTimersByTimeAsync(1000)
  expect(late()).toBe(0)
})

// #931: a cover that ran out of time went back by choosing the level for the player, which pinned
// it against Auto and cleared their own settings, even when no level had changed.
it.each(['glass', 'level', 'level twice', 'newer choice', 'pinned level', 'dropped return'])('keeps the player\'s quality settings when preparation runs out of time (%s)', async covered => {
  const original = params.snapshot('client')
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('location', { search: '' })
  vi.stubGlobal('navigator', { userAgent: 'test', maxTouchPoints: 0 })
  const quality = new QualityController()
  try {
    quality.setAuto(true)
    const pinned = covered === 'pinned level'
    if (pinned) quality.setLevel(2)
    const { id, min, max } = vehicleShading.def
    params.set(id, vehicleShading.value === min ? max! : min!)
    const before = quality.getQualityState(), chosen = before.level === 1 ? 2 : 1
    expect(before).toMatchObject({ auto: true, pinned, overrides: { [id]: vehicleShading.value } })
    // What the shell queues behind its cover, taken one at a time.
    const queue: Array<() => void> = []
    const { game } = slowManualChange(async () => {})
    quality.manualChange = (_level, apply) => { queue.push(apply) }
    Object.assign(game, { quality })
    const run = async (apply: () => void, glass = false) => {
      const change = game.prepareManualQuality(apply, new AbortController().signal, undefined, glass)
      await vi.advanceTimersByTimeAsync(MANUAL_PREPARE_HARD_MS + 10)
      await change
    }
    if (covered === 'glass') {
      await run(() => {}, true)
      expect(queue).toEqual([])
    } else {
      quality.setLevel(chosen)
      const change = run(queue.shift()!)
      if (covered === 'newer choice') { await vi.advanceTimersByTimeAsync(100); quality.setLevel(3) }
      await change
      expect(quality.getQualityState()).toMatchObject({ level: chosen, pinned: true })
      expect(queue).toHaveLength(1)
      if (covered === 'level twice') await run(queue.shift()!)
      else if (covered === 'dropped return') {
        // The shell let the return go (a room move, an abort). The next change that runs out of
        // time still goes back, to what was live when it began.
        queue.length = 0
        quality.setLevel(before.level === 3 ? 4 : 3)
        await run(queue.shift()!)
        expect(queue).toHaveLength(1)
        queue.shift()!()
        expect(quality.getQualityState()).toMatchObject({ level: chosen, pinned: true })
        return
      } else queue.shift()!()
      expect(queue).toEqual([])
    }
    const after = quality.getQualityState()
    if (covered === 'newer choice') expect(after).toMatchObject({ level: 3, pinned: true })
    else expect({ level: after.level, auto: after.auto, pinned: after.pinned, overrides: after.overrides })
      .toEqual({ level: before.level, auto: true, pinned, overrides: before.overrides })
    if (pinned) {
      // A minute of slow frames: Auto may ease inside a level the player pinned, never leave it.
      for (let i = 0; i < 1200; i++) {
        quality.governor.sample(50)
        expect(quality.governor.level).toBe(before.level)
      }
      expect(quality.governor.rung).toBeGreaterThan(0)
    }
  } finally {
    quality.dispose()
    for (const [id, value] of Object.entries(original)) if (params.get(id)?.value !== value) params.set(id, value, 'preset')
  }
})

it('paces confirmation draws with GPU drains and caps relief pre-warming at thermal status 3', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  vi.stubGlobal('window', { MiraNative: { thermalStatus: () => 3 } })
  const gpuDone = vi.fn(async () => {})
  const scene = new Scene()
  const warmedLevels: number[] = []
  const backend = {
    device: { queue: { onSubmittedWorkDone: gpuDone } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(Promise.resolve())
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
    coveredVariantKey: (preset: { level: number; shed?: boolean }) => `${preset.level}:${preset.shed ? 's' : 'f'}`,
    warmCovered: async (warm: CoveredWarm, preset: { level: number }) => {
      warmedLevels.push(preset.level)
      await warm.yieldFrame('Preparing relief')
      warm.draw()
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [],
    scene,
    backend: 'webgpu',
    camera: new PerspectiveCamera(), distantMeshes: new Map(),
    postChain,
    quality: {
      governor: { level: 3, auto: true, levelPinned: false },
      renderPreset: (level: number) => ({ level, value: () => 0 }),
    },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  const entryRun = game.precompile()
  await vi.advanceTimersByTimeAsync(500)
  await entryRun
  // At thermal status 3, only the immediate next-lower level (2) is pre-warmed, never levels 1 or 0.
  expect(warmedLevels.length).toBeGreaterThan(0)
  expect(Math.min(...warmedLevels)).toBe(2)
  // GPU queue drains between confirmation draws instead of stacking back-to-back submits.
  expect(gpuDone.mock.calls.length).toBeGreaterThanOrEqual(2)
})

it('overlaps warmCpuDuringBatch with WebGPU batch.ready(), emits Compiling graphics pipelines, and finishes before entry resolves', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const scene = new Scene()
  const labels: string[] = []
  let releasePipeline!: () => void
  let pipelineResolved = false
  const pipelinePromise = new Promise<void>(resolve => {
    releasePipeline = () => { pipelineResolved = true; resolve() }
  })
  let cpuStartedWhilePipelinePending = false
  let cpuFinished = false
  let releaseCpu!: () => void
  const cpuHold = new Promise<void>(resolve => { releaseCpu = resolve })
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {} } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(pipelinePromise)
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
  }
  const system: System = {
    warmCpuDuringBatch: async yieldFrame => {
      cpuStartedWhilePipelinePending = !pipelineResolved
      await yieldFrame('Warming Cyber tyres')
      await cpuHold
      cpuFinished = true
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [system],
    scene,
    backend: 'webgpu',
    camera: new PerspectiveCamera(), distantMeshes: new Map(),
    postChain,
    quality: { governor: { level: 3, auto: false, levelPinned: true } },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  let entryResolved = false
  const settleHour = vi.fn()
  const entryRun = game.precompile((label?: string) => { if (label) labels.push(label) }, settleHour).then(() => { entryResolved = true })
  await vi.advanceTimersByTimeAsync(20)
  // Both batch.ready() and warmCpuDuringBatch are running concurrently, and the label moved to Compiling graphics pipelines.
  expect(labels).toContain('Compiling graphics pipelines')
  expect(cpuStartedWhilePipelinePending).toBe(true)
  expect(entryResolved).toBe(false)
  // Even after GPU pipelines finish, warmEntry must wait for CPU tread hulls before revealing play.
  releasePipeline()
  await vi.advanceTimersByTimeAsync(20)
  expect(cpuFinished).toBe(false)
  expect(entryResolved).toBe(false)
  expect(settleHour).not.toHaveBeenCalled()
  releaseCpu()
  await vi.advanceTimersByTimeAsync(200)
  await entryRun
  expect(cpuFinished).toBe(true)
  expect(entryResolved).toBe(true)
  expect(settleHour).toHaveBeenCalledOnce()
})

it('still completes warmCpuDuringBatch before entry resolves on WebGL2 with no CoveredPipelines batch', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  let cpuFinished = false
  const labels: string[] = []
  const system: System = {
    warmCpuDuringBatch: async yieldFrame => {
      await yieldFrame('Warming Cyber tyres')
      cpuFinished = true
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [system],
    scene: new Scene(),
    backend: 'webgl',
    quality: { governor: { level: 2, auto: false, levelPinned: true } },
    renderer: { render: vi.fn(), backend: {} },
  })
  const run = game.precompile((label?: string) => { if (label) labels.push(label) })
  await vi.runAllTimersAsync()
  await run
  expect(cpuFinished).toBe(true)
  expect(labels).toContain('Warming Cyber tyres')
})

it('kicks off prefetchEntryFleet when Play enters waitForEntryWorld', async () => {
  const { shell } = flight()
  const prefetchEntryFleet = vi.fn()
  Object.assign(shell.game, { prefetchEntryFleet })
  Object.assign(shell, { sessionNet: () => null })
  const waiting = Shell.prototype['waitForEntryWorld'].call(shell)
  expect(prefetchEntryFleet).toHaveBeenCalledOnce()
  await vi.runAllTimersAsync()
  await waiting
})

it('builds no shader and lifts no cover until the entered ground has its files (#926)', async () => {
  let arrived!: () => void
  const entryGround = vi.fn(() => new Promise<void>(resolve => { arrived = resolve }))
  const precompile = vi.fn(async () => {})
  const status = { setAttribute: vi.fn(), remove: vi.fn() }
  vi.stubGlobal('document', { createElement: () => status })
  const shell = Object.assign(Object.create(Shell.prototype), {
    bottomStack: { isConnected: true, append: vi.fn() }, ground: { entryGround }, game: { precompile },
  })
  const warming = shell.warmEntryGraphics()
  await Promise.resolve()
  expect(entryGround).toHaveBeenCalledOnce()
  expect(precompile).not.toHaveBeenCalled()
  arrived()
  await warming
  expect(precompile).toHaveBeenCalledOnce()
  expect(status.remove).toHaveBeenCalledOnce()
})

it('starts on the entry fleet\'s files and shapes at descent start, builds no vehicle in the dive (#866), and hands straight to clearCinematicPose(0.9) without a 1.2 s settle stall (#151)', async () => {
  const { shell, galaxy } = flight()
  const prefetchEntryFleet = vi.fn(), shapeEntryFleet = vi.fn()
  const clearCinematicPose = vi.fn()
  const camera = { position: { copy: vi.fn(), distanceTo: () => 50 } }
  Object.assign(shell.game, { prefetchEntryFleet, shapeEntryFleet, camera })
  Object.assign(shell, { cinematic: { setCinematicPose: vi.fn(), clearCinematicPose } })
  const build = vi.fn(() => { shell.started = true })
  const arriving = shell.descent('desert', build)
  expect(shapeEntryFleet).toHaveBeenCalledOnce()
  expect(build).not.toHaveBeenCalled()
  expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
  expect(shell.descentPose).not.toHaveBeenCalled()
  // Making the vehicles is under-cover work (waitForEntryWorld, replaced here): it held the dive for long frames.
  expect(prefetchEntryFleet).not.toHaveBeenCalled()
  galaxy.flightDone = true
  galaxy.afterDiveDraw()
  await vi.advanceTimersByTimeAsync(16)
  expect(build).toHaveBeenCalledOnce()
  // Advance strictly through the 2400 ms aerial dive + a single rAF margin (well below 2400 + 1200 ms).
  await vi.advanceTimersByTimeAsync(2500)
  await arriving
  expect(clearCinematicPose).toHaveBeenCalledWith(0.9)
})

it('skips unused shade=0 Low fleet warming during Medium+ cold entry while keeping Low PostChain warm (#151)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const prevShade = vehicleShading.value
  const runForEntry = async (entryLevel: number, activeShade: number) => {
    params.set(vehicleShading.def.id, activeShade)
    const scene = new Scene()
    const warmedLevels: number[] = []
    const markedShades: number[] = []
    const drawCoveredLowFleet = vi.fn((draw: () => void) => draw())
    const backend = {
      device: { queue: { onSubmittedWorkDone: async () => {} } },
      createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
        promises?.push(Promise.resolve())
      },
      draw: vi.fn(),
    }
    const postChain = {
      render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
      coveredVariantKey: (preset: { level: number; shed?: boolean }) => `${preset.level}:${preset.shed ? 's' : 'f'}`,
      warmCovered: async (warm: CoveredWarm, preset: { level: number }) => {
        warmedLevels.push(preset.level)
        await warm.yieldFrame('Preparing relief')
        warm.draw()
      },
    }
    const game = Object.assign(Object.create(Game.prototype), {
      systems: [{ drawCoveredLowFleet }],
      scene,
      backend: 'webgpu',
      camera: new PerspectiveCamera(), distantMeshes: new Map(),
      postChain,
      quality: {
        governor: { level: entryLevel, auto: true, levelPinned: false },
        renderPreset: (level: number) => ({ level, value: () => (level <= 1 ? 0 : 2) }),
        markVehicleShadingWarmed: (tier: number) => { markedShades.push(tier) },
      },
      renderer: {
        render: vi.fn(),
        _nodes: { nodeFrame: { frameId: 0 } },
        backend,
      },
    })
    const run = game.precompile()
    await vi.runAllTimersAsync()
    await run
    return { warmedLevels, markedShades, drawCoveredLowFleet }
  }
  try {
    // Medium (entryLevel=2, activeShade=2) drops to Low (level=1, shade=0): keeps Low PostChain warm,
    // skips drawCoveredLowFleet, and never marks shade=0 warmed so resolveVehicleShading clamps Auto drops.
    const med = await runForEntry(2, 2)
    expect(med.warmedLevels).toContain(1)
    expect(med.drawCoveredLowFleet).not.toHaveBeenCalled()
    expect(med.markedShades).not.toContain(0)
    expect(med.markedShades).toContain(2)

    // Low (entryLevel=1, activeShade=0) still marks shade=0 warmed normally.
    const low = await runForEntry(1, 0)
    expect(low.warmedLevels).toContain(0)
    expect(low.markedShades).toContain(0)
  } finally {
    params.set(vehicleShading.def.id, prevShade)
  }
})

it('keeps Desktop High relief warming on entry shading so Auto High->Medium->Minimal never switches to unwarmed tier 1 (#962)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const prevShade = vehicleShading.value
  const scene = new Scene()
  const vehicle = new Group()
  const body = new Mesh(new BoxGeometry(), setRole(new MeshStandardMaterial({ color: 0x3366aa }), 'paint'))
  body.name = 'body'
  const canopy = new Mesh(new BoxGeometry(), setRole(new MeshStandardMaterial({ color: 0x22ccff }), 'canopy'))
  canopy.name = 'Canopy'
  vehicle.add(body, canopy)
  scene.add(vehicle)
  params.set(vehicleShading.def.id, 2) // Desktop High entry shading
  const disposeShowroom = applyShowroom(vehicle, () => {})
  try {
    const tier2BodyMat = body.material
    const tier2CanopyMat = canopy.material
    const warmedLevels: number[] = []
    const markedShades: number[] = []
    const materialsByLevel = new Map<number, { body: unknown; canopy: unknown }[]>()
    let activePresetLevel: number | null = null
    const backend = {
      device: { queue: { onSubmittedWorkDone: async () => {} } },
      createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
        promises?.push(Promise.resolve())
      },
      draw: vi.fn(),
    }
    const postChain = {
      render: vi.fn(() => {
        if (activePresetLevel !== null && body.layers.mask !== 0) {
          const seen = materialsByLevel.get(activePresetLevel) ?? []
          seen.push({ body: body.material, canopy: canopy.material })
          materialsByLevel.set(activePresetLevel, seen)
        }
        backend.createRenderPipeline({ object: body, scene, pipeline: {}, geometry: body.geometry }, null)
      }),
      coveredVariantKey: (preset: { level: number; shed?: boolean }) =>
        preset.level === 0 ? 'off' : `${preset.level}:${preset.shed ? 's' : 'f'}`,
      warmCovered: async (warm: CoveredWarm, preset: { level: number }) => {
        warmedLevels.push(preset.level)
        activePresetLevel = preset.level
        try {
          await warm.yieldFrame('Preparing relief')
          warm.draw()
        } finally {
          activePresetLevel = null
        }
      },
    }
    const desktopShading = [0, 0, 1, 2, 3, 3]
    const game = Object.assign(Object.create(Game.prototype), {
      systems: [],
      scene,
      backend: 'webgpu',
      camera: new PerspectiveCamera(), distantMeshes: new Map(),
      postChain,
      quality: {
        governor: { level: 3, auto: true, levelPinned: false },
        renderPreset: (level: number) => ({ level, value: () => desktopShading[level] }),
        markVehicleShadingWarmed: (tier: number) => { markedShades.push(tier) },
      },
      renderer: {
        render: vi.fn(),
        _nodes: { nodeFrame: { frameId: 0 } },
        backend,
      },
    })
    const run = game.precompile()
    await vi.runAllTimersAsync()
    await run

    // Relief PostChain and Minimal direct-to-canvas targets still warm.
    expect(warmedLevels).toContain(2)
    expect(warmedLevels).toContain(1)
    expect(warmedLevels).toContain(0)
    // Every relief level draw (Medium, Low, Minimal, both discovery and confirmation) uses the exact tier-2 entry materials.
    for (const lvl of [2, 1, 0]) {
      const seen = materialsByLevel.get(lvl) ?? []
      expect(seen.length).toBeGreaterThan(0)
      for (const entry of seen) {
        expect(entry.body).toBe(tier2BodyMat)
        expect(entry.canopy).toBe(tier2CanopyMat)
      }
    }
    // Only entry shading (tier 2) is marked warmed; tier 1 (Medium) and tier 0 (Low/Minimal) are NOT
    // marked warmed under Medium's unclouded graph so Auto drops never trigger tier-1 glass/paint rebuilds.
    expect(markedShades).toContain(2)
    expect(markedShades).not.toContain(1)
    expect(markedShades).not.toContain(0)
  } finally {
    disposeShowroom()
    body.geometry.dispose()
    canopy.geometry.dispose()
    params.set(vehicleShading.def.id, prevShade)
  }
})

it('dispatches WebGPU relief PostChain discovery ahead of small systems and distant fleet poses (LJF #151)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const events: string[] = []
  let preTargetSceneMask = -1
  const scene = new Scene()
  const nearMesh = new Mesh()
  const farMesh = new Mesh()
  // A shader that takes the longest to build, out of sight at the start: hidden, inside a hidden group.
  const slowMesh = new Mesh()
  const hidden = new Group()
  slowMesh.visible = hidden.visible = false
  hidden.add(slowMesh)
  scene.add(nearMesh, farMesh, hidden)
  let slowInFirstWorldDraw: boolean | null = null
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {} } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(Promise.resolve())
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => {
      if (preTargetSceneMask === -1) preTargetSceneMask = nearMesh.layers.mask
      events.push('world')
      if (nearMesh.layers.mask) slowInFirstWorldDraw ??= slowMesh.visible && hidden.visible && !slowMesh.frustumCulled
      backend.createRenderPipeline({ object: nearMesh, scene, pipeline: {}, geometry: nearMesh.geometry }, null)
    }),
    coveredVariantKey: (preset: { level: number; shed?: boolean }) => `${preset.level}:${preset.shed ? 's' : 'f'}`,
    warmCovered: async (warm: CoveredWarm, preset: { level: number; shed?: boolean }) => {
      events.push(`post:${preset.level}:${preset.shed ? 's' : 'f'}`)
      await warm.yieldFrame('Preparing post effects')
      warm.draw()
    },
  }
  const fleetSystem = {
    warmInLobby: true,
    async warmEntryFleet(warm: CoveredWarm) {
      events.push('nearFleet')
      warm.stage?.({ key: 'near:1', owner: nearMesh, expose: draw => draw('buggy', nearMesh, 'near:1') })
    },
    async warmCovered(warm: CoveredWarm) {
      events.push('farFleet')
      warm.stage?.({ key: 'far:1', owner: farMesh, expose: draw => draw('buggy', farMesh, 'far:1') })
    },
  }
  let staged = false
  const smallSystem = {
    async stageLongestMeshes() {
      await Promise.resolve()
      staged = true
    },
    *precompileLongestMeshes() {
      if (staged) yield slowMesh
    },
    *precompileMeshes() {
      events.push('hiddenWorldFx')
    },
    async warmCovered() {
      events.push('smallSystem')
    },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [fleetSystem, smallSystem],
    scene,
    backend: 'webgpu',
    camera: new PerspectiveCamera(), distantMeshes: new Map(),
    postChain,
    confirmedVehicleLooks: () => new Set<string>(),
    drawVehicleLook: vi.fn(() => true),
    quality: {
      governor: { level: 3, auto: true, levelPinned: false },
      renderPreset: (level: number, _base?: boolean, shed?: boolean) => ({ level, shed: !!shed, value: () => 2 }),
      markVehicleShadingWarmed: vi.fn(),
    },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  const run = game.precompile()
  await vi.runAllTimersAsync()
  await run

  // Discovery order: shed + lower-relief PostChain pre-dispatch (empty scene) -> primary world -> nearFleet -> hidden world FX -> warmAlternates -> smallSystem -> farFleet.
  expect(preTargetSceneMask).toBe(0)
  expect(nearMesh.layers.mask).toBe(1)
  // Started last, the longest build would hold up the end of the entry for everyone (#1019).
  expect(slowInFirstWorldDraw).toBe(true)
  expect([slowMesh.visible, hidden.visible, slowMesh.frustumCulled]).toEqual([false, false, true])
  const idxPreShed = events.indexOf('post:3:s')
  const idxPreLower = events.indexOf('post:2:f')
  const idxWorld = events.indexOf('world')
  const idxNear = events.indexOf('nearFleet')
  const idxHiddenFx = events.indexOf('hiddenWorldFx')
  const idxPostLowerAlternate = events.indexOf('post:2:f', idxHiddenFx)
  const idxSmall = events.indexOf('smallSystem')
  const idxFar = events.indexOf('farFleet')
  expect(idxPreShed).toBe(0)
  expect(idxPreLower).toBeGreaterThan(idxPreShed)
  expect(idxPreLower).toBeLessThan(idxNear)
  expect(idxWorld).toBeGreaterThan(idxPreShed)
  expect(idxNear).toBeGreaterThan(idxWorld)
  expect(idxHiddenFx).toBeGreaterThan(idxNear)
  expect(idxPostLowerAlternate).toBeGreaterThan(idxHiddenFx)
  expect(idxSmall).toBeGreaterThan(idxPostLowerAlternate)
  expect(idxFar).toBeGreaterThan(idxSmall)
})

it('pre-dispatches both shed and lower relief PostChain targets on unpinned Auto when keys are distinct (#151)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const warn = vi.spyOn(console, 'warn')
  const events: string[] = []
  const scene = new Scene()
  const mesh = new Mesh()
  scene.add(mesh)
  const backend = {
    device: { queue: { onSubmittedWorkDone: async () => {} } },
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(Promise.resolve())
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => {
      backend.createRenderPipeline({ object: mesh, scene, pipeline: {}, geometry: mesh.geometry }, null)
    }),
    coveredVariantKey: (preset: { level: number; shed?: boolean }) =>
      preset.level === 0 ? 'off' : `${preset.level}:${preset.shed ? 's' : 'f'}`,
    warmCovered: async (warm: CoveredWarm, preset: { level: number; shed?: boolean }) => {
      events.push(`post:${preset.level}:${preset.shed ? 's' : 'f'}`)
      await warm.yieldFrame('Preparing post effects')
      warm.draw()
    },
  }
  const fleet = {
    warmInLobby: true,
    async warmEntryFleet() { events.push('nearFleet') },
  }
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [fleet],
    scene,
    backend: 'webgpu',
    camera: new PerspectiveCamera(), distantMeshes: new Map(),
    postChain,
    confirmedVehicleLooks: () => new Set<string>(),
    drawVehicleLook: vi.fn(() => true),
    quality: {
      governor: { level: 2, auto: true, levelPinned: false },
      renderPreset: (level: number, _base?: boolean, shed?: boolean) => ({ level, shed: !!shed, value: () => 2 }),
      markVehicleShadingWarmed: vi.fn(),
    },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  const run = game.precompile()
  await vi.runAllTimersAsync()
  await run
  // The warm-up reports a failure only as a warning, so without this a run cut short would pass.
  expect(warn).not.toHaveBeenCalledWith('Covered entry warm-up failed', expect.anything())

  const idxNear = events.indexOf('nearFleet')
  const preEvents = events.slice(0, idxNear)
  expect(preEvents).toContain('post:2:s')
  expect(preEvents).toContain('post:1:f')
  expect(preEvents).not.toContain('post:0:f')
})

it('routes WebGL 2 KHR_parallel_shader_compile through the single-batch LJF path with one ready() barrier (#151)', async () => {
  const sent = entryReports()
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const warn = vi.spyOn(console, 'warn')
  const events: string[] = []
  const scene = new Scene()
  const nearMesh = new Mesh()
  const farMesh = new Mesh()
  scene.add(nearMesh, farMesh)
  const backend = {
    parallel: {},
    createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
      promises?.push(Promise.resolve())
    },
    draw: vi.fn(),
  }
  const postChain = {
    render: vi.fn(() => {
      backend.createRenderPipeline({ object: nearMesh, scene, pipeline: {}, geometry: nearMesh.geometry }, null)
    }),
    coveredVariantKey: (preset: { level: number; shed?: boolean }) =>
      preset.level === 0 ? 'off' : `${preset.level}:${preset.shed ? 's' : 'f'}`,
    warmCovered: async (warm: CoveredWarm, preset: { level: number; shed?: boolean }) => {
      events.push(`post:${preset.level}:${preset.shed ? 's' : 'f'}`)
      await warm.yieldFrame('Preparing post effects')
      warm.draw()
    },
  }
  const fleetSystem = {
    warmInLobby: true,
    async warmEntryFleet(warm: CoveredWarm) {
      events.push('nearFleet')
      warm.stage?.({ key: 'near:1', owner: nearMesh, expose: draw => draw('buggy', nearMesh, 'near:1') })
    },
    async warmCovered(warm: CoveredWarm) {
      events.push('farFleet')
      warm.stage?.({ key: 'far:1', owner: farMesh, expose: draw => draw('buggy', farMesh, 'far:1') })
    },
  }
  const cpuSystem = {
    async warmCpuDuringBatch() {
      events.push('cpuWarm')
    },
  }
  const labels: string[] = []
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [fleetSystem, cpuSystem],
    scene,
    backend: 'webgl',
    postChain,
    confirmedVehicleLooks: () => new Set<string>(),
    drawVehicleLook: vi.fn(() => true),
    quality: {
      governor: { level: 2, auto: true, levelPinned: false },
      renderPreset: (level: number, _base?: boolean, shed?: boolean) => ({ level, shed: !!shed, value: () => 2 }),
      markVehicleShadingWarmed: vi.fn(),
    },
    renderer: {
      render: vi.fn(),
      _nodes: { nodeFrame: { frameId: 0 } },
      backend,
    },
  })
  const run = game.precompile((label: string) => { labels.push(label) })
  await vi.runAllTimersAsync()
  await run
  // The warm-up reports a failure only as a warning, so without this a run cut short would pass.
  expect(warn).not.toHaveBeenCalledWith('Covered entry warm-up failed', expect.anything())

  // Exactly ONE Compiling graphics pipelines barrier (single unified batch instead of 2 or 5 serial barriers).
  expect(labels.filter(l => l === 'Compiling graphics pipelines')).toHaveLength(1)
  // The first draw, one discovery sweep, then one confirmation pass after the pipelines are built.
  expect(labels.filter(l => l === 'Preparing world')).toHaveLength(3)
  expect(sent).toEqual([expect.objectContaining({ kind: 'entry_done', backend: 'webgl2' })])
  // Both shed and lower relief post targets pre-dispatched before nearFleet; farFleet discovered before cpuWarm/ready().
  const idxNear = events.indexOf('nearFleet')
  const idxFar = events.indexOf('farFleet')
  const idxCpu = events.indexOf('cpuWarm')
  expect(events.slice(0, idxNear)).toContain('post:2:s')
  expect(events.slice(0, idxNear)).toContain('post:1:f')
  expect(idxFar).toBeGreaterThan(idxNear)
  expect(idxCpu).toBeGreaterThan(idxFar)
})

it('reports the first entry once, even across a second world, and never waits on reporting (#1134)', async () => {
  vi.useFakeTimers()
  const sent = entryReports()
  const game = Object.assign(Object.create(Game.prototype), {
    systems: [], backend: 'webgpu', renderer: {},
    warmEntry: () => new Promise<boolean>(resolve => setTimeout(() => resolve(true), 4_000)),
  })
  const first = game.precompile()
  await vi.advanceTimersByTimeAsync(3_999)
  expect(sent).toHaveLength(0)
  await vi.advanceTimersByTimeAsync(1)
  await first
  const second = game.precompile()
  await vi.advanceTimersByTimeAsync(4_000)
  await second
  expect(sent).toEqual([expect.objectContaining({ kind: 'entry_done', attempt: 4, backend: 'webgpu' })])
  setReportTransport(() => { throw new Error('transport down') })
  const safe = game.precompile()
  await vi.runAllTimersAsync()
  await expect(safe).resolves.toBeUndefined()
})

it('skips full-fleet Minimal relief sweep when Minimal shares the base PostChain target (#1252)', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  const runCase = async (minimalKey: string) => {
    const scene = new Scene()
    const calls: Array<{ level: number; allLooks: boolean }> = []
    let activeLevel = -1
    const backend = {
      device: { queue: { onSubmittedWorkDone: async () => {} } },
      createRenderPipeline(_obj: unknown, promises: Promise<unknown>[] | null) {
        promises?.push(Promise.resolve())
      },
      draw: vi.fn(),
    }
    const postChain = {
      render: vi.fn(() => { backend.createRenderPipeline({ object: {}, scene, pipeline: {}, geometry: {} }, null) }),
      coveredVariantKey: (preset: { level: number; shed?: boolean }) =>
        preset.level === 0 ? minimalKey : preset.level === 1 ? 'base' : `${preset.level}:${preset.shed ? 's' : 'f'}`,
      warmCovered: async (warm: CoveredWarm, preset: { level: number }) => {
        activeLevel = preset.level
        await warm.yieldFrame('Preparing relief')
        warm.draw()
      },
    }
    const game = Object.assign(Object.create(Game.prototype), {
      systems: [{
        drawReliefFleet(allLooks: boolean, submit: (roots: readonly unknown[]) => void) {
          if (activeLevel >= 0) calls.push({ level: activeLevel, allLooks })
          submit([])
        },
      }],
      scene,
      backend: 'webgpu',
      camera: new PerspectiveCamera(), distantMeshes: new Map(),
      postChain,
      quality: {
        governor: { level: 3, auto: true, levelPinned: false },
        renderPreset: (level: number) => ({ level, value: () => (level <= 1 ? 0 : 2) }),
        markVehicleShadingWarmed: vi.fn(),
      },
      renderer: {
        render: vi.fn(),
        _nodes: { nodeFrame: { frameId: 0 } },
        backend,
      },
    })
    const run = game.precompile()
    await vi.runAllTimersAsync()
    await run
    return calls.filter(c => c.level === 0)
  }

  const sharedBase = await runCase('base')
  expect(sharedBase.length).toBeGreaterThan(0)
  expect(sharedBase.every(c => c.allLooks === false)).toBe(true)

  const directOff = await runCase('off')
  expect(directOff.length).toBeGreaterThan(0)
  expect(directOff.every(c => c.allLooks === true)).toBe(true)
})


it('prepares what a system names for an entry while a crossing is held too, without showing it or waiting for its shader', async () => {
  // Left out, a lead behind the next ridge stops the driver's frame when it first comes into sight (#993).
  const scene = new Scene(), solid = () => new Mesh(new BoxGeometry(), new MeshBasicMaterial())
  const ground = solid(), lead = solid(), beyond = new Group().add(lead)
  beyond.visible = false
  scene.add(ground, beyond)
  const asked = new Set<object>(), drawn = new Set<object>()
  const backend = {
    device: {},
    createRenderPipeline({ object }: { object: object }, promises: Promise<unknown>[] | null) {
      asked.add(object)
      promises?.push(object === lead ? new Promise(() => {}) : Promise.resolve())
    },
    draw({ object }: { object: object }) { drawn.add(object) },
  }
  const renderer = asRenderer(scene, backend, object => { if (!asked.has(object)) backend.createRenderPipeline({ object, scene } as { object: object }, null) })
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const systems: System[] = [{ prepareCoveredDraw() { throw new Error('one that fails holds up nobody') } }, { precompileMeshes: () => [lead] }]
  const terrain = { ready: false }
  const { arch, frame: next } = heldCrossing({ scene, backend, renderer, terrain, systems })
  // Added after the arch, as the water's effects are. It hides what is idle just before every draw.
  systems.push({ prepareWorldDraw() { beyond.visible = false } })
  const frame = async () => {
    await next()
    expect(beyond.visible).toBe(false)
  }
  for (let i = 0; i < 5; i++) await frame()
  expect(arch.farDrawn).toBe(false)
  terrain.ready = true
  for (let i = 0; i < 20 && !arch.farDrawn; i++) await frame()
  expect(arch.farDrawn).toBe(true)
  expect(asked).toEqual(new Set([ground, lead]))
  expect(drawn).toEqual(new Set([ground]))
  expect(warned).toHaveBeenCalledOnce()
  // In sight at last, it is drawn like anything else.
  beyond.visible = true
  scene.traverseVisible(object => backend.draw({ object }))
  expect(drawn).toContain(lead)
})

it('asks for what nobody sees yet a little in each draw of a held crossing, and lets nobody go before all of it', async () => {
  // Asked for in one draw, all that a world keeps hidden was one still picture in the ring for as long as it took (#993).
  const scene = new Scene(), solid = () => new Mesh(new BoxGeometry(), new MeshBasicMaterial())
  const hidden = Array.from({ length: 9 }, solid)
  for (const mesh of hidden) mesh.visible = false
  scene.add(solid(), ...hidden)
  let time = 1000
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => time), asked: number[] = []
  try {
    const backend = { device: {}, createRenderPipeline() {}, draw({ object }: { object: object }) { expect(hidden).not.toContain(object) } }
    let took = 0
    // An object costs a quarter of what a draw may take. One, the fifth, costs three draws by itself.
    const renderer = asRenderer(scene, backend, object => {
      const at = hidden.indexOf(object as typeof hidden[number])
      if (at >= 0) { asked.push(at); took += at === 4 ? 3 * ARCH_HOLD_SLICE_MS : ARCH_HOLD_SLICE_MS / 4; time = 1000 + took }
    })
    // Its own preparation takes a whole draw's time, so nothing is asked for in that draw.
    const dear: System = { prepareCoveredDraw() { took += 2 * ARCH_HOLD_SLICE_MS; time = 1000 + took }, precompileMeshes: () => hidden.slice(6) }
    const { arch, frame } = heldCrossing({ scene, backend, renderer, terrain: { ready: true }, systems: [{ precompileMeshes: () => hidden.slice(0, 6) }, dear] })
    const draws: number[][] = []
    for (let i = 0; i < 30 && !arch.farDrawn; i++) {
      const before = took
      await frame()
      draws.push(asked.splice(0))
      // Past its time by one object at the most, and what cannot be divided has the draw to itself.
      const dearest = draws.at(-1)!.includes(4) ? 3 : took - before === 2 * ARCH_HOLD_SLICE_MS && !draws.at(-1)!.length ? 2 : 1
      expect(took - before).toBeLessThan((dearest + 1) * ARCH_HOLD_SLICE_MS)
    }
    expect(arch.farDrawn).toBe(true)
    // Each once and all of them, over more draws than one.
    expect(draws.flat().sort()).toEqual(hidden.map((_, i) => i))
    expect(draws.filter(list => list.length > 0).length).toBeGreaterThan(2)
  } finally { clock.mockRestore() }
})

it('asks first for what takes longest to build, whoever names it and wherever the camera looks', async () => {
  // The open leads' water is the largest shader on Ice, and out of sight at most arrivals (#1019). Asked for after
  // the rest of the world it is ready after the rest, and a driver who has reached a lead by then sees it come in late.
  const scene = new Scene(), [near, water, far] = Array.from({ length: 3 }, () => new Mesh(new BoxGeometry(), new MeshBasicMaterial()))
  for (const mesh of [near, water, far]) mesh.visible = false
  scene.add(near, water, far)
  const asked: object[] = []
  const backend = { device: {}, createRenderPipeline() {}, draw({ object }: { object: object }) { expect([near, water, far]).not.toContain(object) } }
  const renderer = asRenderer(scene, backend, object => { asked.push(object) })
  const systems: System[] = [{ precompileMeshes: () => [near] }, { precompileLongestMeshes: () => [water], precompileMeshes: () => [far] }]
  const { arch, frame } = heldCrossing({ scene, backend, renderer, terrain: { ready: true }, systems })
  for (let i = 0; i < 20 && !asked.length; i++) await frame()
  expect(asked).toEqual([water])
  for (let i = 0; i < 20 && !arch.farDrawn; i++) await frame()
  expect(arch.farDrawn).toBe(true)
  expect(asked).toEqual([water, near, far])
})

/** Three's own path for an object: made ready, then drawn. Whatever replaces `renderObject` for a draw is met by every object. */
function asRenderer(scene: Scene, backend: { draw(drawn: { object: object }): void }, makeReady: (object: object) => void) {
  return {
    backend, _currentRenderContext: { id: 1 },
    renderObject(object: Object3D, ..._rest: unknown[]) { makeReady(object); backend.draw({ object }) },
    draw() { scene.traverseVisible((object: Object3D) => { if (object instanceof Mesh) this.renderObject(object, scene, null, object.geometry, object.material, null, null, null, null) }) },
  }
}

/** A crossing held behind its picture, and the game's own way from its systems' last word to the draw. */
function heldCrossing({ scene, backend, renderer, terrain, systems }: {
  scene: Scene; backend: ConstructorParameters<typeof HoldPipelines>[0]; renderer: { draw(): void }; terrain: { ready: boolean }; systems: System[]
}) {
  const game = Object.assign(Object.create(Game.prototype), { systems, scene, renderer, beforeNextDraw: null })
  const arch = Object.assign(Object.create(WorldArch.prototype), {
    game, terrain, hold: new HoldPipelines(backend, scene, () => false), view: { apertureMesh: { visible: true } }, filling: true,
  })
  Object.defineProperty(game, 'prepareWorldDrawSystems', { get: () => [arch, ...systems.filter(system => system.prepareWorldDraw)] })
  const frame = async () => {
    game.prepareWorldDraws()
    renderer.draw()
    await new Promise(resolve => setTimeout(resolve))
  }
  return { arch, frame }
}
