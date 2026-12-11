/**
 * One game in an iframe, driven like tools/cinema.mjs drives its page, but on the game's ordinary
 * real-time loop: the same window.mira handles (camera.playPath, bots.choreo.play, Input.external,
 * the parameter registry), no capture clock. The iframe is same origin (server.mjs proxies the
 * game), so the page calls into it directly.
 */
import { applyAxes, axesAt } from './lib/cinema-scene.mjs'

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))

/** Poll `test` every 200 ms until it is true; throws `what` after `ms`. */
async function until(test, ms, what) {
  const end = performance.now() + ms
  for (;;) {
    let ok = false
    try { ok = test() } catch { ok = false }
    if (ok) return
    if (performance.now() > end) throw new Error(`${what}: not within ${Math.round(ms / 1000)} s`)
    await wait(200)
  }
}

export class GameView {
  constructor(iframe) {
    this.iframe = iframe
    this.scene = null       // the server's scene response: { raw, read, address }
    this.address = null     // the address loaded, so a scene in the same world reuses the page
    this.at = null          // simulation time of timeline 0 while playing
    this.inputs = []        // keys still to send
    this.axes = []          // analogue control keys
    this.held = new Set()   // keys down now, released on stop
    this.home = null        // where the player stood when the world was entered
    this.quality = 2
    this.gameSound = false
    this.scaleNow = 1       // simulated seconds per real second (slow motion, speed ramps)
  }

  get win() { return this.iframe.contentWindow }
  get mira() { return this.win?.mira }
  get ready() { return this.scene !== null && this.mira?.game !== undefined }

  /** Load a scene's world (or reuse the page when the world is the same) and set its look. */
  async load(scene, { quality = this.quality, onStatus = () => {} } = {}) {
    this.stop()
    this.quality = quality
    const read = scene.read
    const address = `${scene.address}&gfx=${quality}`
    if (address.replace(/room=[^&]*/, '') !== this.address?.replace(/room=[^&]*/, '')) {
      this.scene = null
      // The player's saved vehicle choice, as tools/cinema.mjs writes it before the game loads.
      try {
        if (read.playerChoice) localStorage.setItem('mira.vehicle', JSON.stringify(read.playerChoice))
        else localStorage.removeItem('mira.vehicle')
      } catch { /* storage refused */ }
      onStatus('loading the world')
      await new Promise((ok) => { this.iframe.addEventListener('load', ok, { once: true }); this.iframe.src = address })
      this.address = address
      await until(() => this.mira?.game?.tick > 30, 180000, 'Starting the game')
      onStatus('entering')
      await until(() => entered(this.mira), 180000, 'Entering the world')
      const body = this.mira.player.body, here = body.translation(), q = body.rotation()
      this.home = { x: here.x, z: here.z, heading: Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)) }
    }
    this.scene = scene
    const s = this.mira
    installTimeScale(s.game, this)
    const look = {
      'gfx.auto': false, 'gfx.quality': quality, 'daydream.seconds': 0, 'sun.dayLength': read.dayLength ?? 0, 'hud.mode': 2,
      'audio.muted': !this.gameSound,
      ...(read.timeOfDay !== null && read.timeOfDay !== undefined ? { 'sun.timeOfDay': read.timeOfDay } : {}),
      ...withoutFilm(read.params ?? {}),
    }
    const missing = []
    for (const [id, v] of Object.entries(look)) { if (s.params.get(id)) s.params.set(id, v); else missing.push(id) }
    const count = typeof scene.raw.bots?.bots === 'number' ? scene.raw.bots.bots : Number(s.params.get('bots.count')?.value ?? 0)
    if (typeof s.bots.setCapture === 'function') s.bots.setCapture({ count, kinds: scene.raw.bots?.kinds })
    onStatus('settling')
    await settle(s, 8000)
    return { missing, hooks: { camera: typeof s.camera?.playPath === 'function', choreo: typeof s.bots?.choreo?.play === 'function' } }
  }

  /**
   * Start the timeline so that timeline time `from` is now plus `delay` seconds. From 0 it is the
   * shot exactly as filmed (the action runs from its first cue). From later it is approximate: the
   * camera is exact, keys before `from` are sent at once, and every bot cue before it fires in the
   * first step, from its own places.
   */
  async play(from = 0, delay = 0.2) {
    if (!this.ready) throw new Error('No scene loaded')
    this.stop()
    const s = this.mira, raw = this.scene.raw, read = this.scene.read
    const V = s.game.camera.position.constructor, t = s.terrain
    const start = read.start ?? this.home
    if (start) {
      const ground = Math.max(t.heightAt(start.x, start.z), t.liquidHeightAt?.(start.x, start.z) ?? -Infinity)
      s.player.teleport(new V(start.x, ground + (start.clearance ?? 1.2), start.z), start.heading ?? 0)
    }
    if (read.timeOfDay !== null && read.timeOfDay !== undefined) s.params.set('sun.timeOfDay', read.timeOfDay)
    // Keys first: tick() may run while playPath is awaited, as soon as `at` is set.
    this.inputs = (read.input ?? []).slice().sort((a, b) => a.at - b.at)
    this.axes = read.axes ?? []
    const at = s.game.time + delay - from
    this.at = at
    if (raw.camera) await s.camera.playPath(raw.camera, { at })
    if (raw.bots) s.bots.choreo.play(raw.bots, { at: at - 0.02 })
    this.tick()
  }

  /** The timeline's time now, or null when not playing. */
  get time() { return this.at === null || !this.mira ? null : this.mira.game.time - this.at }

  /** Each animation frame: keys due, analogue controls, and the open-gate zoom. */
  tick() {
    const s = this.mira
    if (!s?.game) return
    const read = this.scene?.read
    // Open gate: the composed frame's horizontal field of view, more above and below, as
    // Game.captureDraw does for a capture (zoom = canvas aspect over the composed aspect).
    const cam = s.game.camera
    const zoom = read?.openGate ? Math.min(1, cam.aspect / read.openGate) : 1
    if (Math.abs(cam.zoom - zoom) > 1e-6) { cam.zoom = zoom; cam.updateProjectionMatrix() }
    const T = this.time
    if (T === null || T < 0) return
    while (this.inputs.length && this.inputs[0].at <= T) {
      const e = this.inputs.shift()
      if (e.down) this.held.add(e.code); else this.held.delete(e.code)
      this.win.dispatchEvent(new this.win.KeyboardEvent(e.down ? 'keydown' : 'keyup', { code: e.code, bubbles: true }))
    }
    if (this.axes.length) applyAxes(s.game.input.external, axesAt(this.axes, T))
  }

  stop() {
    this.scaleNow = 1
    const s = this.mira
    if (!s?.game) { this.at = null; return }
    if (this.at !== null) {
      try { s.bots.choreo?.stop() } catch { /* not running */ }
      try { s.camera.stopPath?.(0) } catch { /* not running */ }
    }
    for (const code of this.held) this.win.dispatchEvent(new this.win.KeyboardEvent('keyup', { code, bubbles: true }))
    this.held.clear()
    if (s.game.input?.external) applyAxes(s.game.input.external, {})
    this.at = null
  }

  /** The game's next drawn frame, copied to a canvas of its own size (10 s at most). */
  grab() {
    return new Promise((ok, fail) => {
      const timer = setTimeout(() => { this.onDrawn = null; fail(new Error('No frame drawn within 10 s')) }, 10000)
      this.onDrawn = (canvas) => {
        clearTimeout(timer)
        const copy = document.createElement('canvas'); copy.width = canvas.width; copy.height = canvas.height
        copy.getContext('2d').drawImage(canvas, 0, 0)
        ok(copy)
      }
    })
  }

  setGameSound(on) {
    this.gameSound = on
    this.mira?.params.set('audio.muted', !on)
  }
}

/**
 * Slow motion on the ordinary loop, with no game code: Game.step measures a frame as now minus
 * `last`, so moving `last` closer to now before each step makes the frame, and everything run on
 * the simulation clock (physics, bots, the camera path, Game.time), that much shorter. Wall-clock
 * animation (water, clouds, shader time) keeps real time. Installed once per page, on the instance;
 * the loop calls this.step through its bound arrow, so the instance's own step is the one run.
 */
function installTimeScale(game, view) {
  if (game.__previsTimeScale) return
  // The game's own clock: the iframe's performance has a different time origin from this page's.
  const clock = view.win.performance
  const step = game.step
  game.step = function scaledStep() {
    const k = view.scaleNow
    if (k !== 1 && Number.isFinite(k) && k > 0) { const now = clock.now(); this.last = now - (now - this.last) * k }
    const result = step.call(this)
    // A still: the canvas copied in the same task as its draw, while a WebGPU canvas still holds it.
    if (view.onDrawn) { const done = view.onDrawn; view.onDrawn = null; done(this.canvas) }
    return result
  }
  game.__previsTimeScale = true
}

/** The film look raises ranges for a 4K master; previs keeps the quality level it is given. */
function withoutFilm(params) {
  const out = { ...params }
  for (const id of ['cover.detail', 'vehicle.detailNear', 'vehicle.shadowFar', 'post.cloudSteps', 'post.volumetricFogSteps']) delete out[id]
  return out
}

/** In the world and drawing (tools/cinema.mjs `entered`). */
function entered(s) {
  const p = s?.player
  return Boolean(s?.shell?.playing && !s.shell.dropping && s.terrain.ready !== false && !s.game.holdDraws
    && (p.kind === 'jet' || p.kind === 'hovercraft' || p.wheelsGrounded > 0))
}

/** Up to `max` ms for shaders, terrain and arriving bots to finish (tools/cinema.mjs `settle`, shorter). */
async function settle(s, max) {
  const g = s.game, end = performance.now() + max
  let calm = 0
  while (performance.now() < end && calm < 5) {
    await wait(100)
    const busy = (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading || s.terrain.ready === false ||
      (s.terrain.preparing?.size ?? 0) > 0 || s.bots.arriving || (s.bots.leaving?.size ?? 0) > 0
    calm = busy ? 0 : calm + 1
  }
}
