/**
 * The shade table (sky.shadeTable, issue 954): the shadow mountains and clouds cast through the air, at the
 * levels whose sky takes none in its own steps.
 *
 * The bugs these catch:
 *  - a player who has not turned it on pays for it: another shader, a table, or the land's shadow swept every
 *    few frames at the levels with the least to spare;
 *  - the air is shaded twice, by the sky's own steps and by the table, so a level step darkens the sky;
 *  - the shadow in the sky stays where it was while the player drives on or the sun moves;
 *  - a teleport or a first dawn stops the game while the whole sweep is worked out in one frame.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { createEnvironment } from '../../src/world/Environment'
import { applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { SHADE_TABLE_MOVE, SkyViewLut, type SkyTableKind } from '../../src/world/sky/SkyViewLut'
import { atmoShade, setAtmoShadeMaps } from '../../src/world/sky/atmoNodes'
import { atmoLive } from '../../src/world/sky/planetaryAtmo'
import { skyPaintedDeck, skyShadeTable } from '../../src/world/sky/skyParams'
import { createSkyShade } from '../../src/world/weather/skyShade'
import { SHADE_CELLS, sampleShadeGround } from '../../src/world/weather/terrainShade'

const saved = new Map<string, ParamValue>()
const set = (id: string, value: ParamValue) => {
  const p = params.get(id)
  if (!p) return
  if (!saved.has(id)) saved.set(id, p.value)
  params.set(id, value)
}
afterEach(() => {
  for (const [id, value] of saved) params.set(id, value)
  saved.clear()
})
/** A graphics level, as far as the sky goes: its number and its own sky settings. */
function level(profile: 'desktop' | 'mobile', n: QualityLevel) {
  set(qualityProfile.def.id, profile === 'mobile' ? 1 : 2)
  set(qualityLevel.def.id, n)
  for (const [id, value] of Object.entries(presetFor(n, profile))) if (id.startsWith('sky.')) set(id, value)
}
function settings(deck: number, table: number) {
  set(skyPaintedDeck.def.id, deck)
  set(skyShadeTable.def.id, table)
}
/** The pairs with either setting at 0. */
const OFF = [[0, 0], [0, 1], [2, 0]] as const

/** The sky's fragment shader, with three's running object numbers replaced by their order of first use. */
function dome(deck: number, table: number) {
  settings(deck, table)
  const sky = new AlienSkyMesh()
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  try {
    const builder = new THREE.WGSLNodeBuilder(sky, renderer) as THREE.WGSLNodeBuilder & { scene: THREE.Scene; camera: THREE.Camera; build(): void; fragmentShader: string }
    builder.scene = new THREE.Scene()
    builder.camera = new THREE.PerspectiveCamera()
    builder.build()
    const seen = new Map<string, string>()
    const text = builder.fragmentShader.replace(/\b([A-Za-z]\w*?_)(\d+)\b/g, (whole, stem) => {
      if (!seen.has(whole)) seen.set(whole, `${stem}#${seen.size}`)
      return seen.get(whole)!
    })
    return { text, textures: (text.match(/var\s+\w+\s*:\s*texture_/g) ?? []).length, table: sky.getShadeTable()?.kind ?? null, view: sky.getViewLut()?.kind ?? null }
  } finally {
    sky.geometry.dispose()
    ;(sky.material as THREE.Material).dispose()
  }
}

describe('the shade table in the sky\'s shader', () => {
  it('is in it only with the painted deck on and its own setting above 0, and then costs a marching sky one texture', () => {
    level('desktop', 2)
    const [plain, tableAlone, deckAlone] = OFF.map(([deck, table]) => dome(deck, table))
    expect(tableAlone.text).toBe(plain.text)
    for (const off of [plain, tableAlone, deckAlone]) expect(off.table).toBeNull()
    const both = dome(2, 1)
    expect(both.table).toBe('shade')
    expect(both.textures).toBe(deckAlone.textures + 1)
  })

  it('costs the phone\'s sky nothing a pixel: the sky-view table it already reads takes the shade', () => {
    level('mobile', 2)
    const deckAlone = dome(1, 0), both = dome(1, 1)
    expect(deckAlone.view).toBe('sky')
    expect(both.view).toBe('shadedSky')
    expect(both.table).toBeNull()
    expect(both.text).toBe(deckAlone.text)
  })
})

describe('drawing the shade table', () => {
  /** A renderer that draws nothing: every method it is asked for answers null. */
  const renderer = () => new Proxy({ autoClear: true } as Record<string | symbol, unknown>, { get: (own, name) => name in own ? own[name] : () => null }) as unknown as THREE.WebGPURenderer
  /** The kinds of value the sky itself hands over (AlienSkyMesh). A tint is a vector: a colour has no x, y or z, and a table is not drawn from what is not a number. */
  const table = (kind: SkyTableKind) => new SkyViewLut({
    sunDirection: { value: new THREE.Vector3(0.5, 0.5, 0.7).normalize() },
    mieDirectionalG: { value: 0.76 },
    mieParams: { value: new THREE.Vector4(1, 1, 1, 1) },
    glowTint: { value: new THREE.Vector3(1, 1, 1) },
    duskTint: { value: new THREE.Vector3(1, 1, 1) },
    sunTerms: { value: new THREE.Vector4(1, 1, 1, 1) },
    gradePlanetarySky: ray => ray.light,
  }, kind)

  it('happens when the player, the shade or the weather moves, and not on a still frame', () => {
    const on = atmoLive.on, shade = { ...atmoShade }, map = new THREE.DataTexture(new Uint8Array(4), 1, 1), cover = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    atmoLive.on = 1
    Object.assign(atmoShade, { table: 1, blend: 1, camX: 0, camZ: 0, cloud: 0.4 })
    setAtmoShadeMaps(map, cover)
    const moves: [string, () => void][] = [
      ['the player drove on', () => { atmoShade.camX += SHADE_TABLE_MOVE * 2 }],
      ['the shade glides to its latest sweep', () => { atmoShade.blend = 0.5 }],
      ['a sweep was shown', () => { map.needsUpdate = true }],
      ['the clouds were laid out again', () => { cover.needsUpdate = true }],
      ['more of the sky clouded over', () => { atmoShade.cloud = 0.6 }],
    ]
    const shaded = [table('shade'), table('shadedSky')], sky = table('sky')
    try {
      const all = [...shaded, sky]
      for (const t of all) {
        expect(t.ready, t.kind).toBe(false)
        // Drawn the first time it is asked for, ahead of the sky that reads it: no frame of the sky goes without its shade.
        t.update(renderer())
        expect(t.ready, t.kind).toBe(true)
        t.update(renderer())
        expect(t.stats.renders, t.kind).toBe(1)
      }
      for (const [i, [what, move]] of moves.entries()) {
        move()
        for (const t of all) { t.update(renderer()); t.update(renderer()) }
        for (const t of shaded) expect(t.stats.renders, `${t.kind}: ${what}`).toBe(i + 2)
        // The shipped table holds no shade: none of this may cost it a draw.
        expect(sky.stats.renders, what).toBe(1)
      }
      // At night the phone's table has no shade in it: drawn once without, then not again for driving on.
      const night = shaded[1]
      atmoShade.table = 0
      night.update(renderer())
      const drawn = night.stats.renders
      atmoShade.camX += 50
      night.update(renderer())
      expect(night.stats.renders).toBe(drawn)
    } finally {
      for (const t of [...shaded, sky]) t.dispose()
      setAtmoShadeMaps(null, null)
      Object.assign(atmoShade, shade)
      atmoLive.on = on
      map.dispose(); cover.dispose()
    }
  })
})

describe('the land\'s shadow in the sky, swept for the table', () => {
  const make = () => createEnvironment({
    scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), renderer: { toneMappingExposure: 1 }, worldDrawDue: () => false,
  } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
  function world(hour: number, run: (env: ReturnType<typeof make>) => void) {
    const all = params.snapshot('all')
    const env = make()
    try {
      applyPlanet('alpine', 4, { timeOfDay: hour })
      params.applySnapshot({ 'sun.dayLength': 0, 'sun.spatialScale': 0, 'sky.lobbyCelestial': 0, 'sky.planetaryAtmo': 1 })
      run(env)
    } finally {
      env.dispose?.()
      params.applySnapshot(all)
    }
  }
  const frames = (env: ReturnType<typeof make>, n: number) => { for (let i = 0; i < n; i++) env.update!(1 / 60, i / 60) }

  it('never runs at a painted level with either setting at 0, by day or by night', () => {
    level('desktop', 2); settings(0, 0)
    for (const hour of [12, 0]) world(hour, env => {
      for (const [profile, n] of [['desktop', 0], ['desktop', 2], ['mobile', 0], ['mobile', 3]] as const) for (const [deck, table] of OFF) {
        level(profile, n); settings(deck, table)
        frames(env, 2)
        const where = `${profile} level ${n}, hour ${hour}, deck ${deck}, table ${table}`
        expect(env.skyShade.sweeps, where).toBe(0)
        expect(atmoShade.table, where).toBe(0)
      }
      // The same frames with both on do sweep, so the zeros above say something.
      settings(2, 1)
      frames(env, 1)
      expect(env.skyShade.sweeps).toBe(1)
    })
  })

  it('has its first whole sweep on the first frame, at night too, so dawn does not stop the game for it', () => {
    level('desktop', 2); settings(2, 1)
    world(0, env => {
      frames(env, 1)
      expect(env.sunDirection.y).toBeLessThan(0)
      expect(env.skyShade.sweeps).toBe(1)
      expect(atmoShade.table).toBe(0)
      frames(env, 5)
      expect(env.skyShade.sweeps).toBe(1)
    })
  })

  it('shades the air once: by the table under High, by the sky\'s own steps from High up, and never by both or neither', () => {
    level('desktop', 2); settings(2, 1)
    world(12, env => {
      frames(env, 1)
      expect([atmoShade.strength > 0, atmoShade.table > 0]).toEqual([false, true])
      for (const [n, own] of [[3, true], [2, false], [4, true], [1, false]] as const) {
        level('desktop', n); settings(2, 1)
        frames(env, 1)
        expect([atmoShade.strength > 0, atmoShade.table > 0], `level ${n}`).toEqual([own, !own])
      }
    })
  })

  it('works a teleport out over several frames for the table, and at once without it, as shipped', () => {
    const size = 2048
    updateCurve(new THREE.Vector3(0, 10, 0), size)
    const ground = { data: sampleShadeGround({ size, heightAt: (x, z) => 100 * Math.exp(-(x * x + z * z) / 9000) }), cells: SHADE_CELLS, version: 1 }
    const sun = { x: 0.8, y: 0.5, z: 0.33 }
    for (const spread of [false, true]) {
      const shade = createSkyShade({ size }, { heights: () => ground })
      shade.refresh(sun, 0, 0, false, spread)
      expect(shade.sweeps).toBe(1)
      shade.refresh(sun, 600, 0, false, spread)
      expect(shade.sweeps).toBe(spread ? 1 : 2)
      const until = performance.now() + 2000
      while (shade.sweeps < 2 && performance.now() < until) shade.refresh(sun, 600, 0, false, spread)
      expect(shade.sweeps).toBe(2)
      shade.dispose()
    }
  })
})
