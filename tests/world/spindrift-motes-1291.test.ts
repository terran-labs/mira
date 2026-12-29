import { afterAll, afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, seaDrift, spindrift } from '../../shared/params'
import { presetFor } from '../../src/core/quality'
import { LOOK_ALPINE } from '../../src/world/terrain/settings'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { snowClearance, Spindrift } from '../../src/world/weather/Spindrift'
import { prevailingWindHeading, setWeatherClock } from '../../src/world/weather/wind'

// The wind turns with the clock, and strips are laid along it.
setWeatherClock(() => 1505)
afterAll(() => setWeatherClock(() => Date.now() / 1000))

const original = spindrift.value, drift = seaDrift.value
afterEach(() => {
  params.set(spindrift.def.id, original)
  params.set(seaDrift.def.id, drift)
})

function fixture(change = {}) {
  const game = { scene: new T.Scene(), camera: new T.PerspectiveCamera() }
  const ground = {
    lookIndex: () => LOOK_GLACIAL as number,
    surfaceAt: (): 'grass' | 'snow' | 'rock' | 'track' | 'ice' => 'snow',
    heightAt: (x: number, z: number) => 7 + .17 * x - .12 * z,
    liquidHeightAt: () => -Infinity,
    ...change,
  }
  const system = new Spindrift(game, ground, {
    sunColor: new T.Color(), lightDirection: new T.Vector3(0, 1, 0), horizonColor: new T.Color(),
  })
  const move = (x: number, z: number, dt = 1) => {
    game.camera.position.set(x, ground.heightAt(x, z) + 3, z)
    system.update(dt)
  }
  return { game, ground, system, move }
}

describe('blowing snow (#1291)', () => {
  it('keeps snow off the rear tires without clearing the meadow when looking away', () => {
    const camera = new T.PerspectiveCamera()
    // Glacial 526290, the two arrival cameras where a wisp crossed the rear tires.
    for (const [eye, at] of [
      [[-569.438, 6.513, -251.485], [-571.345, 4.859, -242.513]],
      [[-541.002, 8.998, -235.036], [-547.797, 7.343, -228.918]],
    ]) {
      const player = new T.Vector3().fromArray(at)
      camera.position.fromArray(eye)
      camera.lookAt(player)
      const rear = player.clone().lerp(camera.position, .12)
      expect(snowClearance(camera, player)).toBeGreaterThan(camera.position.distanceTo(rear))
      camera.rotateY(Math.PI)
      expect(snowClearance(camera, player)).toBe(snowClearance(camera))
    }
  })

  it('uses the local sheet normal even where a strip bends or crosses a slope', () => {
    params.set(spindrift.def.id, 2)
    const { system, move } = fixture()
    move(0, 0)
    const g = system.ribbons.geometry
    const points = g.getAttribute('position'), plane = g.getAttribute('gustPlane')
    const uv = g.getAttribute('strand')
    let worst = 0
    for (let i = 2; i < points.count - 2; i += 2) {
      if (uv.getX(i) === 0 || uv.getX(i) === 1) continue
      const tx = points.getX(i + 2) - points.getX(i - 2), tz = points.getZ(i + 2) - points.getZ(i - 2)
      const nx = plane.getZ(i), nz = plane.getW(i)
      worst = Math.max(worst, Math.abs(nx * tx + nz * tz) / Math.hypot(tx, tz), Math.abs(Math.hypot(nx, nz) - 1))
    }
    expect(worst).toBeLessThan(.03)
    system.dispose()
  })

  // Metres beyond the edge of a strip of ground that lies 12 m wide across the wind.
  const wind = prevailingWindHeading()
  const past = (x: number, z: number) => Math.abs(x * Math.cos(wind) + z * Math.sin(wind)) - 6
  const strips = (change = {}) => {
    params.set(spindrift.def.id, 2)
    const { system, move } = fixture(change)
    move(0, 0)
    expect(system.ribbons.visible).toBe(true)
    const { position, strand, gustPlane } = system.ribbons.geometry.attributes
    const points = Array.from({ length: position.count }, (_, i) => ({
      past: past(position.getX(i), position.getZ(i)), centre: past(gustPlane.getX(i), gustPlane.getY(i)), shown: strand.getW(i),
    }))
    system.dispose()
    return points
  }

  it('draws no strip up a wall or over bare rock, and leaves those on gentle snow whole (#1491)', () => {
    // A point lies at most 1.3 m from the next one of its strip.
    const step = 1.3, open = strips()
    // Strips are at least 0.48 m tall and are drawn by their height, so none is faded here.
    for (const p of open) expect(p.shown).toBeGreaterThan(.47)
    const walls = strips({ heightAt: (x: number, z: number) => 4 * Math.max(0, past(x, z)) })
    const rock = strips({ surfaceAt: (x: number, z: number) => past(x, z) > 0 ? 'rock' : 'snow' })
    for (const points of [walls, rock]) {
      expect(points.some(p => p.past > step)).toBe(true)
      expect(points.some(p => p.past < -step)).toBe(true)
      points.forEach((p, i) => {
        if (p.past > step) expect(p.shown).toBe(0)
        if (p.past < -step && p.centre < 0) expect(p.shown).toBe(open[i].shown)
      })
    }
  })

  it('blows across a level track from the snow beside it (#1491)', () => {
    const open = strips(), track = strips({ surfaceAt: (x: number, z: number) => past(x, z) < 0 ? 'track' : 'snow' })
    expect(track.some(p => p.past < 0 && p.centre > 0)).toBe(true)
    track.forEach((p, i) => expect(p.shown).toBe(p.centre < 0 ? 0 : open[i].shown))
  })

  // Sea ice over a deep bed, an open lead 9 m wide through it, and a snowy shore from x = 60 on.
  const lead = (x: number) => x > 8 && x < 17
  const frozen = {
    iceSurfaceLevel: 0,
    surfaceAt: (x: number) => x > 60 ? 'snow' as const : 'ice' as const,
    renderHeightAt: (x: number) => x > 60 ? 1 : -12,
    heightAt: (x: number) => x > 60 ? 1 : lead(x) ? -12 : 0,
    liquidHeightAt: (x: number) => lead(x) ? 0 : -Infinity,
  }

  /** Runs frames and says how many points were laid anew, how strongly any showed as it changed, and the strongest of all. */
  function watch(game: ReturnType<typeof fixture>['game'], system: Spindrift, frames: number, run: (frame: number) => void) {
    const { position, strand, gustPlane } = system.ribbons.geometry.attributes, eye = game.camera.position
    // What the shader leaves of a point after its gust and its distance.
    const opacity = (i: number) => {
      const age = T.MathUtils.euclideanModulo(system['clock'].value / 7 + strand.getZ(i), 1)
      const far = Math.max((gustPlane.getX(i) - eye.x) ** 2 + (gustPlane.getY(i) - eye.z) ** 2,
        (position.getX(i) - eye.x) ** 2 + (position.getZ(i) - eye.z) ** 2) * system['range'].value.y
      return strand.getW(i) * T.MathUtils.smoothstep(age, 0, .18) * (1 - T.MathUtils.smoothstep(age, .64, 1)) *
        (1 - T.MathUtils.smoothstep(far, .49, 1)) * system['strength'].value
    }
    const was = Array.from({ length: strand.count }, () => ({ x: NaN, z: NaN, opacity: 0 }))
    let laid = 0, jump = 0, most = 0
    for (let frame = 0; frame < frames; frame++) {
      run(frame)
      was.forEach((p, i) => {
        const x = position.getX(i), z = position.getZ(i), now = opacity(i)
        most = Math.max(most, now)
        if (frame && (p.x !== x || p.z !== z)) {
          laid++
          jump = Math.max(jump, now, p.opacity)
        }
        p.x = x
        p.z = z
        p.opacity = now
      })
    }
    return { laid, jump, most }
  }

  it('drifts over a frozen sea on top of the ice, and never over open water (#1505)', () => {
    params.set(seaDrift.def.id, 1)
    for (const budget of [1, 2]) {
      params.set(spindrift.def.id, budget)
      const { system, move } = fixture(frozen)
      for (let i = 0; i < 4; i++) move(0, 0)
      expect(system.ribbons.visible).toBe(true)
      const { position, strand } = system.ribbons.geometry.attributes, { start, count } = system.ribbons.geometry.drawRange
      const drawn = [...new Set(system.ribbons.geometry.index!.array.slice(start, start + count))]
      let shown = 0
      for (const i of drawn) {
        if (strand.getW(i) === 0) continue
        shown++
        const x = position.getX(i)
        expect(lead(x)).toBe(false)
        // The shader lifts every point by at least 0.1 m.
        expect(position.getY(i) + .1).toBeGreaterThan(frozen.heightAt(x) - 1e-4)
      }
      expect(shown).toBeGreaterThan(drawn.length / 5)
      system.dispose()
    }
  })

  it('lays, moves and changes strips only where they cannot be seen, from the sea ice onto the shore (#1505)', () => {
    params.set(seaDrift.def.id, 1)
    params.set(spindrift.def.id, 2)
    const { game, system, move } = fixture(frozen)
    for (let i = 0; i < 4; i++) move(-40, 0)
    const seen = watch(game, system, 480, frame => move(-40 + frame / 3, 0, 1 / 60))
    expect(seen.laid).toBeGreaterThan(1000)
    expect(seen.most).toBeGreaterThan(.2)
    expect(seen.jump).toBeLessThan(.03)
    system.dispose()
  })

  it('turns with the wind without changing a strip in the middle of its gust or leaving the ice bare (#1505)', () => {
    params.set(seaDrift.def.id, 1)
    params.set(spindrift.def.id, 2)
    const { game, system, move } = fixture(frozen)
    // The wind's own slow swing, twice as fast as it blows.
    let seconds = 1505, least = Infinity, most = -Infinity, bare = 0
    const strand = system.ribbons.geometry.getAttribute('strand'), points = 30
    setWeatherClock(() => seconds)
    try {
      for (let i = 0; i < 4; i++) move(0, 0)
      const seen = watch(game, system, 3600, () => {
        seconds += 2 / 30
        least = Math.min(least, prevailingWindHeading())
        most = Math.max(most, prevailingWindHeading())
        move(0, 0, 1 / 30)
        let empty = 0
        for (let i = 0; i < strand.count; i += points) if (!Array.from({ length: points }, (_, k) => strand.getW(i + k)).some(Boolean)) empty++
        bare = Math.max(bare, empty * points / strand.count)
      })
      expect(most - least).toBeGreaterThan(.4)
      expect(Math.abs(system['gusts']['heading'] - prevailingWindHeading())).toBeLessThan(.6)
      expect(bare).toBeLessThan(.5)
      expect(seen.laid).toBeGreaterThan(1000)
      expect(seen.jump).toBeLessThan(.03)
    } finally {
      setWeatherClock(() => 1505)
      system.dispose()
    }
  })

  it('goes on through a brush stroke by the shore, and lies on the new ground once each gust has passed (#1505, #1508)', () => {
    params.set(seaDrift.def.id, 1)
    params.set(spindrift.def.id, 2)
    let raised = false, stroke = true, tell = () => {}
    const bank = (x: number) => raised && x > -20 && x < -8
    const { system, move } = fixture({
      ...frozen,
      surfaceAt: (x: number) => bank(x) ? 'snow' : frozen.surfaceAt(x),
      renderHeightAt: (x: number) => bank(x) ? 3 : frozen.renderHeightAt(x),
      heightAt: (x: number) => bank(x) ? 3 : frozen.heightAt(x),
      onRegenerate: (run: () => void) => { tell = run; return () => {} },
      regeneratedByReshape: () => stroke,
    })
    for (let i = 0; i < 4; i++) move(0, 0)
    const { position, strand } = system.ribbons.geometry.attributes, laid = position.array.slice()
    raised = true
    tell()
    move(0, 0, 0)
    expect(position.array).toEqual(laid)
    for (let i = 0; i < 14; i++) move(0, 0, .5)
    let onBank = 0
    for (let i = 0; i < strand.count; i++) {
      if (strand.getW(i) === 0 || !bank(position.getX(i))) continue
      onBank++
      expect(position.getY(i) + .1).toBeGreaterThan(3 - 1e-4)
    }
    expect(onBank).toBeGreaterThan(20)
    // Another world begins with strips of its own.
    raised = stroke = false
    const last = position.array.slice()
    tell()
    move(0, 0, 0)
    expect(position.array).not.toEqual(last)
    system.dispose()
  })

  it('leaves the strips on land and on an inland lake as they are (#1505)', () => {
    for (const kind of ['snow', 'ice'] as const) {
      const change = { iceSurfaceLevel: 0, surfaceAt: () => kind, heightAt: () => 7 }
      params.set(seaDrift.def.id, 0)
      const before = strips(change)
      params.set(seaDrift.def.id, 1)
      expect(strips(change)).toEqual(before)
    }
  })

  it('keeps low presets clear, uses fewer crystals on phones and stays within two draws', () => {
    const { game, system, move } = fixture()
    const id = spindrift.def.id
    for (const profile of ['desktop', 'mobile'] as const) {
      for (const level of [0, 1] as const) expect(presetFor(level, profile)[id]).toBe(0)
    }
    const counts = []
    for (const [profile, level] of [['desktop', 3], ['mobile', 3], ['mobile', 2]] as const) {
      params.set(id, presetFor(level, profile)[id])
      move(0, 0)
      expect(game.scene.children.filter(o => o.visible)).toHaveLength(2)
      expect(system.ribbons.material.forceSinglePass).toBe(true)
      for (const mesh of system.precompileMeshes()) expect(waterSortOf(mesh)).toBe('tracked')
      counts.push((system.motes.geometry as T.InstancedBufferGeometry).instanceCount)
    }
    for (const phone of counts.slice(1)) {
      expect(phone).toBeGreaterThan(0)
      expect(phone).toBeLessThan(counts[0])
    }
    params.set(id, 0)
    move(0, 0)
    expect([...system.precompileMeshes()]).toHaveLength(0)
    expect(game.scene.children.some(o => o.visible)).toBe(false)
    system.dispose()
    expect(game.scene.children).toHaveLength(0)
  })

  it('resamples a ridge after a camera jump and keeps snow out of meadows and underwater', () => {
    params.set(spindrift.def.id, 2)
    const { ground, system, move } = fixture()
    move(0, 0)
    move(-500, 100)
    const points = system.ribbons.geometry.getAttribute('position')
    for (let i = 0; i < points.count; i += 2) {
      expect(points.getX(i)).toBeLessThan(-400)
      expect(points.getY(i)).toBeCloseTo(ground.heightAt(points.getX(i), points.getZ(i)), 3)
      expect(points.getY(i + 1)).toBeGreaterThan(points.getY(i))
    }
    // Glacial's cliffs are bare slate; its tracks run through snow, so crystals still hang over them (#1441).
    ground.surfaceAt = () => 'rock'
    move(0, 0)
    expect(system.motes.visible || system.ribbons.visible).toBe(false)
    ground.surfaceAt = () => 'track'
    move(0, 0)
    expect(system.motes.visible).toBe(true)
    ground.surfaceAt = () => 'grass'
    ground.lookIndex = () => LOOK_ALPINE
    move(0, 0)
    expect(system.motes.visible || system.ribbons.visible).toBe(false)
    ground.surfaceAt = () => 'snow'
    move(0, 0)
    expect(system.motes.visible && system.ribbons.visible).toBe(true)
    ground.liquidHeightAt = () => 50
    move(0, 0)
    expect(system.motes.visible || system.ribbons.visible).toBe(false)
    system.dispose()
  })
})
