/**
 * World arch (#993): the far view's data. What must stay true: every destination gives a finite
 * picture (a NaN height or colour is a black or torn opening), the sliced generator makes the same
 * world as the single call (a phone with no worker must see the same place), the far ground is the
 * destination's own ground, and a phone never gets a tier that redraws every frame.
 */
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DataUtils, DirectionalLight, GLSLNodeBuilder, HalfFloatType, Matrix3, Matrix4, Mesh, MeshBasicMaterial, NodeFrame, PerspectiveCamera, PlaneGeometry, RenderPipeline, RenderTarget, Scene, Vector2, Vector3, Vector4, WGSLNodeBuilder, WebGPUCoordinateSystem, WebGPURenderer, type Material } from 'three/webgpu'
import { mrt, output, uniform, velocity } from 'three/tsl'
import { tileSize } from '../../shared/protocol'
import { roomSeconds } from '../../src/core/clock'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { inArchClearing } from '../../src/world/arch/archClearing'
import { plantMarsRocks } from '../../src/world/terrain/marsRockLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { generateTerrain } from '../../src/world/terrain/generate'
import { curveOffsetAt, updateCurve } from '../../src/world/curve'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { aerialMie, aerialRayleigh, aerialScattering, skyDuskSkyLift, skyTerminatorScale, skyTerminatorScaleFrom, skyMarsBlueLow, skyMarsBlueNoon, skyMarsBlueTightness, skyMarsDustSpread, skyMarsDustWarmth, skyMarsSunSize, skyMarsSunsetDepth } from '../../shared/previewParams'
import { marsDustOptics, marsSunScale, marsSunsetDisc, SUN_DISC_EDGE, sunDiscShape } from '../../src/world/sky/marsSky'
import { ATMO_EYE_HEIGHT, planetarySkyRadiance } from '../../src/world/sky/planetaryAtmo'
import { aerialLive, updateAerialLive } from '../../src/world/sky/aerialPerspective'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { hourAt, planetDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { skyClock } from '../../src/world/sky/localHour'
import { duskLiftAtSun, planetStarFrame, terminatorLive, terminatorSpread } from '../../src/world/sky/terminator'
import { solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { sunAzimuth, sunSpatialScale, sunTilt } from '../../src/world/sky/skyParams'
import { archHour, archSun } from '../../src/world/arch/archClock'
import type { FarPlanets } from '../../src/world/arch/farPlanets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { treeContact } from '../../src/world/terrain/trees'
import { FIRE_ASH, fireGround } from '../../src/world/terrain/fireGround'
import { fireSkyReturn } from '../../src/world/terrain/fireSkyReturn'
import { PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, fireGroundLook } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { presetCell } from '../../src/core/quality'
import { glowMarked, markGlow } from '../../src/fx/post/glowMark'
import { shadowToeNow } from '../../src/fx/post/looks'
import { PostChain } from '../../src/fx/post/PostChain'
import { archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS, FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED, archOpeningOutlineBottom, archOpeningOutlineTop, type ArchSite, type PortalPose } from '../../src/world/arch/contract'
import { MARK_STONE, buildArchShape } from '../../src/world/arch/archShapes'
import { FarView, FarWorldQueue } from '../../src/world/arch/FarView'
import { cameraRing } from './archCameraRing'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { FarDim } from '../../src/world/arch/farDim'
import { FAR_GRADE_SIDE, gradeCube, graded, greyGrade, noGrade, packFar, shownTone, toneMapped, unpackFar, worldGrade } from '../../src/world/arch/farGrade'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { unsortedTransparent } from '../../src/world/water/acrossSurface'
import { shaftLook } from '../../src/world/weather/shaftLooks'
import { createTerrainShade, landEdgeSpan, landShadow, landShadowAmount, landShadowSoftHeight, landShadowSoftness, landShadowStrength, landSunlightAt, sampleShadeGround } from '../../src/world/weather/terrainShade'
import { FAR_MESH_SIDE, FAR_OPENING_MARGIN, buildFarDeck, buildFarFineMesh, buildFarMesh, buildFarOpening, farDeckStone, farGroundRings, farRingIndices } from '../../src/world/arch/farMesh'
import { FAR_DAY_SHARE, emptyFarDay, farAir, farDaySteps } from '../../src/world/arch/farAir'
import { FAR_LAYERS, FAR_PAINT_PIECES, farWorldRows } from '../../src/world/arch/farLayers'
import { copyFarHour, emptyFarHour, readFarHour, slideAir, slideNumbers, slideSky } from '../../src/world/arch/farHour'
import { FarPool } from '../../src/world/arch/farPool'
import { farEyeOverSill } from '../../src/world/arch/farSight'
import { groundReference } from '../../src/world/lightRig'
import { DIM_FROM, DIM_GROUND_PART, DUSK_FLOOR_FROM, dimAmount, dimGain, dimShown, duskGroundFloor, lightDimContrast, moonlitDimShare } from '../../src/world/sky/dimLight'
import { horizonColors, luminance, type RGB, type Vec3 } from '../../src/world/sky/skyMath'
import { NIGHT_SKY_DIR_Y, STARLIGHT_EXPOSED_TARGET } from '../../src/world/sky/starlightNight'
import { openGroundMinimumShape } from '../../src/world/terrain/caves/skyAccessNodes'
import { caveMinimum, exposedForShown, gradeDisplay, liveGrade, nightGroundMinimum, nightGroundOwnColour, nightGroundRelief, nightGroundShown, nightLightOnFace, nightReliefOnFace, openGroundTarget, openMinimumTint } from '../../src/world/terrain/caves/skyAccessParams'
import { FAR_FINE_CELL, FAR_FINE_SIDE, FAR_SKY_AZ, FAR_SKY_EL, FAR_WORLD_CELLS, buildFarWorld, farAtmo, farHeightAt, farPlanetRadius, farRecipe, farSky, farSkyParams, farStarFrame, farWorldSteps, inOneGo, terrainSteps } from '../../src/world/arch/farWorld'
import { archFarView, archShimmer, farViewTier } from '../../src/world/arch/farViewParams'
import { archGroundOf, archSite } from '../../src/world/arch/archLayout'
import { addFarPlants } from '../../src/world/arch/farPlants'
import { FarStandingBuilder, addFarBase } from '../../src/world/arch/farStanding'
import { generateWorldSpaceBase, selectSpaceBaseArchetype } from '../../src/world/architecture/archetypes'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { wrapCoord } from '../../shared/wrap'
import { buildStages, shaderScopeErrors, wgslReservedKeywordErrors } from '../lib/shaderScope'
import { runShader, sumOf } from '../lib/shaderSum'

// Each far world also generates the destination's full ground to find its arch site: seconds, not milliseconds, on a busy machine.
vi.setConfig({ testTimeout: 180_000 })

/** How far a hill's outline in the picture may lie from the world's own, degrees: a peak that lands between the picture's samples, and no more. */
const OUTLINE_LEEWAY = 3
const DESTINATIONS = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp', 'ares']
/**
 * The outline of the land against the sky, seen from `eye` metres up at the middle of `heightAt`:
 * degrees above level for each of `count` bearings round the circle, on a planet of `radius`, out to
 * half a tile. As the game bends its ground (curve.ts), so a hill sinks with distance.
 */
function skyline(heightAt: (dx: number, dz: number) => number, eye: number, radius: number, count: number): Float64Array {
  const out = new Float64Array(count).fill(-90)
  for (let b = 0; b < count; b++) {
    const a = (b / count) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a)
    for (let r = 4; r < 1000; r += 2) {
      const t = Number.isFinite(radius) && radius > 0 ? r / radius : 0, up = radius + heightAt(c * r, s * r)
      const angle = t ? Math.atan2(up * Math.cos(t) - radius - eye, up * Math.sin(t)) : Math.atan2(heightAt(c * r, s * r) - eye, r)
      out[b] = Math.max(out[b], angle * 180 / Math.PI)
    }
  }
  return out
}
/**
 * The most two outlines differ, degrees, either way. A cliff's side is all but upright, so a bearing
 * is held to the range the other outline covers within `near` bearings of it: a metre sideways is
 * no fault, and a peak that is missing or cut is.
 */
function outlineGap(a: Float64Array, b: Float64Array, near: number): { gap: number; at: number } {
  let gap = 0, at = 0
  const n = a.length
  for (const [p, q] of [[a, b], [b, a]]) for (let i = 0; i < n; i++) {
    let low = Infinity, high = -Infinity
    for (let k = -near; k <= near; k++) { const v = q[(i + k + n) % n]; low = Math.min(low, v); high = Math.max(high, v) }
    const off = Math.max(low - p[i], p[i] - high)
    if (off > gap) { gap = off; at = i }
  }
  return { gap, at }
}
/** A renderer that draws nothing: enough for the far view to run its frames. */
const stubRenderer = () => ({
  coordinateSystem: WebGPUCoordinateSystem, toneMappingExposure: 1, autoClear: true,
  getRenderTarget: () => null, setRenderTarget: () => {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, render: () => {},
  getClearColor: () => {}, getClearAlpha: () => 1, setClearColor: () => {},
}) as unknown as WebGPURenderer
const allFinite = (a: ArrayLike<number>) => { for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) return false; return true }

describe('world arch far world', () => {
  it('prepares the back during a front crossing and shows it on the last frame of release', () => {
    const queue = new FarWorldQueue(), renderer = stubRenderer()
    const make = () => new FarView({ renderer, queue, tier: () => FAR_VIEW_LOW_RATE, worker: false, holdGround: true })
    const front = make(), back = make(), camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    const pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const destinations = [{ recipe: 'ice', seed: 3 }, { recipe: 'alpine', seed: 7 }]
    const ring = cameraRing(camera, pose, {
      view: front, other: back, destinations, filling: true, arch: {}, heldPose: () => pose,
    })
    camera.position.set(0, 4, -25)
    camera.lookAt(0, 6, 0)
    camera.updateMatrixWorld()
    try {
      front.setDestination({ recipe: 'archipelago', seed: 8526 })
      back.setSide(false)
      ring['showDestination']()
      ring.update(0.016)
      expect(front.target?.recipe).toBe('archipelago')
      expect(back.target?.recipe).toBe('alpine')
      expect(!!back['daySteps']).toBe(true)
      Object.assign(ring, { filling: false, handingBack: true })
      front.release(0.05)
      ring.update(0.06)
      expect([front.apertureMesh.visible, back.apertureMesh.visible]).toEqual([false, true])
      expect(front.target?.recipe).toBe('ice')
      expect(!!front['daySteps']).toBe(true)
    } finally { front.dispose(); back.dispose(); queue.dispose() }
  })

  it('leaves no full-screen picture behind when the car crosses back during release', () => {
    const queue = new FarWorldQueue(), renderer = stubRenderer()
    const make = () => new FarView({ renderer, queue, worker: false, holdGround: true })
    const front = make(), back = make(), camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    const pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const ring = cameraRing(camera, pose, {
      view: front, other: back, handingBack: true, lock: new Matrix4(), m4: new Matrix4(),
      ay: new Vector3(), az: new Vector3(), game: { camera, renderer: { backend: {} }, scene: new Scene() },
    })
    try {
      front.setDestination({ recipe: 'archipelago', seed: 8526 })
      front.fill = 1
      front.release()
      front.update(camera, pose, 0.05)
      expect(front.isReleasing).toBe(true)
      ring.fill(true, { recipe: 'alpine', seed: 7 }, false)
      expect([front.isReleasing, front.fill, front.dissolve, front['heldMesh'].visible]).toEqual([false, 0, 0, false])
    } finally { ring['hold']?.stop(); front.dispose(); back.dispose(); queue.dispose() }
  })

  it('starts the wanted face immediately when the other gives up its worker', () => {
    const runs: string[] = []
    const queue = new FarWorldQueue(() => ({
      postMessage: ({ dest }: { dest: { recipe: string } }) => runs.push(dest.recipe),
      terminate: () => runs.push('stopped'),
    } as unknown as Worker))
    const first = {}, next = {}
    queue.send(first, { kind: 'farWorld', id: 1, dest: { recipe: 'desert', seed: 7 } }, () => {})
    queue.next(first)
    queue.send(next, { kind: 'farWorld', id: 2, dest: { recipe: 'ice', seed: 2 } }, () => {})
    expect(runs).toEqual(['desert'])
    queue.giveUp(first)
    queue.next(next)
    expect(runs).toEqual(['desert', 'stopped', 'ice'])
    queue.dispose()
  })

  it('takes the new visible seat before the hidden face already waiting', () => {
    const seeds: number[] = []
    const queue = new FarWorldQueue(() => ({
      postMessage: ({ dest }: { dest: { seed: number } }) => seeds.push(dest.seed),
      terminate() {},
    } as unknown as Worker))
    const visible = {}, hidden = {}
    const ask = (face: object, seed: number) => queue.send(face, { kind: 'farWorld', id: seed, dest: { recipe: 'ice', seed } }, () => {})
    ask(visible, 1)
    queue.next(visible)
    ask(hidden, 2)
    queue.giveUp(visible)
    ask(visible, 3)
    queue.next(visible)
    expect(seeds).toEqual([1, 3])
    queue.dispose()
  })

  it('keeps the held painting through release and resizes it only under the settings cover', () => {
    let mobile = false, covered: (() => void) | undefined
    const queue = new FarWorldQueue(), renderer = stubRenderer()
    const view = new FarView({ renderer, queue, tier: () => FAR_VIEW_PAINTED, mobile: () => mobile, holdGround: true })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    const pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const quality = { preparePostChange(_label: string, apply: () => void) { covered = apply } }
    const ring = cameraRing(camera, pose, {
      view, game: { camera, quality }, arch: {}, filling: true, heldPose: () => pose,
      destinations: [{ recipe: 'ice', seed: 3 }, { recipe: 'alpine', seed: 7 }],
    })
    camera.position.set(0, 4, 25)
    camera.lookAt(0, 6, 0)
    camera.updateMatrixWorld()
    try {
      view.setDestination({ recipe: 'archipelago', seed: 8526 })
      const original = view['layers']
      mobile = true
      ring.update(0.05)
      expect(view['layers']).toBe(original)
      Object.assign(ring, { filling: false, handingBack: true })
      view.release(0.1)
      ring.update(0.05)
      expect(view['layers']).toBe(original)
      expect(covered).toBe(undefined)
      ring.update(0.06)
      expect(view['layers']).toBe(original)
      covered!()
      view.syncTier()
      expect(view['layers']?.width).toBe(704)
    } finally { view.dispose(); queue.dispose() }
  })

  it('resizes both paintings on a switch from desktop to mobile at the same tier', () => {
    let mobile = false
    const views = [true, false].map(() => new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_PAINTED, mobile: () => mobile }))
    try {
      mobile = true
      for (const view of views) {
        view.syncTier()
        expect([view['layers']?.width, view['layers']?.height, view['uCopyWidth'].value]).toEqual([704, 888, 704])
      }
    } finally { for (const view of views) view.dispose() }
  })

  it('draws only the side in sight, immediately on a turn, even with both worlds still loading', () => {
    const queue = new FarWorldQueue(), renderer = stubRenderer()
    const make = () => new FarView({ renderer, queue, tier: () => FAR_VIEW_LOW_RATE, worker: false, holdGround: true })
    const front = make(), back = make()
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    const turn = (sign: number) => {
      camera.position.set(0, 4, 25 * sign)
      camera.lookAt(0, 6, 0)
      camera.updateMatrixWorld()
      front.update(camera, { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }, 0.001, sign < 0)
      back.update(camera, { p: [0, 6.5, 0], n: [0, 0, -1], up: [0, 1, 0] }, 0.001, sign > 0)
      expect([front.apertureMesh.visible, back.apertureMesh.visible]).toEqual([sign > 0, sign < 0])
      return [front.stats.renders, back.stats.renders]
    }
    try {
      front.setDestination({ recipe: 'archipelago', seed: 8526 })
      back.setSide(false)
      back.setDestination({ recipe: 'desert', seed: 7 })
      expect(turn(1)).toEqual([1, 0])
      expect(turn(-1)).toEqual([1, 1])
      expect(turn(1)).toEqual([2, 1])
      front.setDestination({ recipe: 'ice', seed: 7 })
      turn(1)
      expect(front.pictured?.recipe).toBe('ice')
    } finally {
      front.dispose()
      back.dispose()
      queue.dispose()
    }
  })

  it('sees a lake across the seam when choosing the ring site', () => {
    const settings = archWorldSettings({ recipe: 'desert', seed: 7, spaceBases: 0 })
    const data = inOneGo(terrainSteps(7, { ...settings, planetSize: 0 }, {}))
    const edge = data.size / 2
    data.heights.fill(0)
    data.lava.pools.push({ x: edge - 2, z: 0, radius: 10, surface: 5 })
    const ground = archGroundOf(data, { level: -10, frozen: false })
    expect(ground.liquidAt(-edge + 2, 0)).toBe(5)
  })

  it('gives every destination a finite ground, sky and sun', () => {
    const times: string[] = [], standing: string[] = [], grounds: string[] = [], layers: string[] = []
    for (const recipe of DESTINATIONS) {
      const t = performance.now()
      const w = buildFarWorld({ recipe, seed: 7 })
      times.push(`${recipe} ${(performance.now() - t).toFixed(0)} ms`)
      expect(w.recipe).toBe(recipe)
      expect(w.resolution).toBe(FAR_WORLD_CELLS)
      expect(allFinite(w.heights)).toBe(true)
      expect(w.colors.length).toBe(w.resolution * w.resolution * 4)
      expect(w.sky.dome.length).toBe(FAR_SKY_AZ * FAR_SKY_EL * 3)
      expect(allFinite(w.sky.dome)).toBe(true)
      expect(allFinite([...w.sky.sun, ...w.sky.light.key, ...w.sky.light.keyLight, ...w.sky.light.least, ...w.sky.light.dim, ...w.sky.light.night, ...w.sky.zenith, ...w.sky.toward, ...w.sky.away, ...w.sky.light.fillSky, ...w.sky.light.fillGround, w.sky.exposure, ...w.sky.fog.mid, w.liquid.level, w.lowest, w.highest])).toBe(true)
      expect(Math.hypot(...w.sky.sun)).toBeCloseTo(1, 3)
      // The ground is not one flat colour: a world drawn as a grey slab is not a place.
      // Fire's shader makes the colour of its glass itself, from the hollows it is told of.
      const seen = new Set<number>(), told = recipe === 'volcanic' ? w.rocks : w.colors
      for (let i = 0; i < told.length; i += 4 * 97) seen.add((told[i] << 16) | (told[i + 1] << 8) | told[i + 2])
      expect(seen.size).toBeGreaterThan(8)
      const mesh = buildFarMesh(w, 120, -340)
      expect(mesh.positions.length).toBe(FAR_MESH_SIDE * FAR_MESH_SIDE * 3)
      expect(allFinite(mesh.positions) && allFinite(mesh.normals)).toBe(true)
      // One vertex that is not a number tears a sheet across the whole opening.
      const { positions, normals, indices, baseTriangles } = w.standing
      expect(allFinite(positions) && allFinite(normals)).toBe(true)
      expect(indices.reduce((most, i) => Math.max(most, i), 0)).toBeLessThan(positions.length / 3)
      standing.push(`${recipe} ${baseTriangles} of bases and ${indices.length / 3 - baseTriangles} of trees`)
      // Ground left out of the draw must lie under the horizon, or a hill is missing from the skyline.
      const R = farPlanetRadius(farRecipe({ recipe, seed: 7 })), eye = w.site.pose.p[1] + ARCH_OPENING_HEIGHT / 2, { from, to } = farGroundRings(w, eye, 0, R)
      const about = buildFarMesh(w, w.site.pose.p[0], w.site.pose.p[2]).positions, half = (FAR_MESH_SIDE - 1) / 2
      const horizon = -Math.acos(Math.min(1, (R + (w.liquid.kind === 'none' ? w.lowest : Math.max(w.lowest, w.liquid.level))) / (R + eye)))
      let highest = -Infinity
      for (let j = 0; j < FAR_MESH_SIDE; j++) for (let i = 0; i < FAR_MESH_SIDE; i++) {
        if (Math.max(Math.abs(i - half), Math.abs(j - half)) <= to) continue
        const p = (j * FAR_MESH_SIDE + i) * 3, r = R + about[p + 1], t = Math.hypot(about[p], about[p + 2]) / R
        highest = Math.max(highest, Math.atan2(r * Math.cos(t) - R - eye, r * Math.sin(t)))
      }
      expect(highest).toBeLessThanOrEqual(horizon + 1e-6)
      // The painted layers' rows: one that is not a number, or upside down, leaves the land out of the picture.
      const { p } = w.site.pose, rows = farWorldRows(w, buildFarMesh(w, p[0], p[2]), buildFarFineMesh(w, p[0], p[2], w.site), buildFarDeck(w, w.site), R)
      for (const side of rows) for (const [low, high] of side) { expect(Number.isFinite(low) && Number.isFinite(high)).toBe(true); expect(high).toBeGreaterThan(low) }
      layers.push(`${recipe} ${rows.map(side => side.map(([low, high], k) => `${low.toFixed(2)}..${high.toFixed(2)} (${(FAR_LAYERS[k].rows / (high - low)).toFixed(0)})`).join(' ')).join(' / ')}`)
      grounds.push(`${recipe} ${(farRingIndices(to) - farRingIndices(from)) / 3}`)
    }
    console.log('far world standing triangles: ' + standing.join(', '))
    console.log('far world coarse ground triangles drawn: ' + grounds.join(', '))
    console.log('far world layers, rise each spans and rows a unit, front / back: ' + layers.join(', '))
    // For the report, not asserted: one generation per destination on this machine.
    console.log('far world generation: ' + times.join(', '))
  })

  it('is the destination\'s own ground: the same heights the world is built from', () => {
    const dest = { recipe: 'alpine', seed: 4 }
    const w = buildFarWorld(dest)
    const real = asPlayed(generateTerrain(dest.seed, archWorldSettings(dest)))
    expect(w.size).toBe(real.size)
    const every = (real.resolution - 1) / (w.resolution - 1)
    let worst = 0
    for (let z = 0; z < w.resolution; z++) for (let x = 0; x < w.resolution; x++) worst = Math.max(worst, Math.abs(real.heights[z * every * real.resolution + x * every] - w.heights[z * w.resolution + x]))
    expect(worst).toBe(0)
    // Every plant in the picture is one of that world's own, to the last bit: a driver would hit one that was not there.
    const planted = new Set<string>(), shown = new Set<string>()
    for (let i = 0; i < real.trees.length; i += TREE_STRIDE) planted.add(`${real.trees[i]},${real.trees[i + 2]}`)
    for (let i = 0; i < w.plants.length; i += 2) shown.add(`${w.plants[i]},${w.plants[i + 1]}`)
    expect(shown.size).toBeGreaterThan(0)
    expect(shown.size).toBe(w.plants.length / 2)
    expect([...shown].filter(at => !planted.has(at))).toEqual([])
    // And the mesh stands on it: the vertex nearest the centre is the copy's own sample there.
    const mesh = buildFarMesh(w, 200, 96)
    const mid = (FAR_MESH_SIDE * FAR_MESH_SIDE - 1) / 2
    const x = 200 + mesh.positions[mid * 3], z = 96 + mesh.positions[mid * 3 + 2]
    expect(mesh.positions[mid * 3 + 1]).toBeCloseTo(farHeightAt(w, x, z), 3)
  })

  it('makes the same world in slices as in one call', () => {
    const dest = { recipe: 'archipelago', seed: 11 }
    const whole = buildFarWorld(dest)
    const steps = farWorldSteps(dest)
    let count = 0, r = steps.next()
    while (!r.done) { count++; r = steps.next() }
    expect(count).toBeGreaterThan(4)
    expect(Array.from(r.value.heights)).toEqual(Array.from(whole.heights))
    expect(Array.from(r.value.colors)).toEqual(Array.from(whole.colors))
    expect(Array.from(r.value.depth)).toEqual(Array.from(whole.depth))
  })

  it('knows each world\'s sea: lava, ice, water or none, and a black sky where there is no air', () => {
    expect(buildFarWorld({ recipe: 'volcanic', seed: 3 }).liquid.kind).toBe('lava')
    expect(buildFarWorld({ recipe: 'ice', seed: 3 }).liquid.kind).toBe('ice')
    expect(buildFarWorld({ recipe: 'archipelago', seed: 3 }).liquid.kind).toBe('water')
    const moon = buildFarWorld({ recipe: 'moon', seed: 3 })
    expect(moon.liquid.kind).toBe('none')
    expect(Math.max(...moon.sky.dome)).toBe(0)
    // The sky alone, which the opening shows before the ground arrives, needs no terrain and is the same sky.
    const early = farSky(farRecipe({ recipe: 'desert', seed: 3 }))
    expect(Array.from(early.sky.dome)).toEqual(Array.from(buildFarWorld({ recipe: 'desert', seed: 3 }).sky.dome))
    // A lake gives back its own world's share of the sky, whatever the water of the near world is set to.
    expect(buildFarWorld({ recipe: 'alpine', seed: 7 }).liquid.mirror).toBe(ALPINE_SIERRA_SETTINGS['water.reflection'])
  })

  it('keeps the daylight sky of Fire the same through the ring at noon, dusk and night', () => {
    const fire = farRecipe({ recipe: 'volcanic', seed: 982014 }), saved = terminatorLive.duskLift
    const through = (nearSunY: number) => {
      terminatorLive.duskLift = duskLiftAtSun(4, nearSunY)
      return farSky(fire, { sun: [-0.39, 0.75, 0.53] }).sky.dome
    }
    try {
      const day = through(1)
      expect(through(0)).toEqual(day)
      expect(through(-1)).toEqual(day)
    } finally { terminatorLive.duskLift = saved }
  })

  it('lights the far ground as the game lights its own, at every hour: never a black cut-out at night', () => {
    // What level ground has after exposure on a full night, by the game's own rule (starlightNight.ts).
    const night = STARLIGHT_EXPOSED_TARGET * Number(params.get('sky.starlightBrightness')!.value)
    for (const recipe of DESTINATIONS) for (let hour = 0; hour < 24; hour += 0.5) {
      const { light, exposure } = farSky(farRecipe({ recipe, seed: 7 }), { hour }).sky
      const level = exposure * (luminance(light.keyLight) * Math.max(0, light.key[1]) + luminance(light.fillSky))
      expect(level, `${recipe} at ${hour} h`).toBeGreaterThan(night * 0.9)
    }
  })

  it('shows ground and trees at dusk and at night as the game shows its own, and by day leaves them alone: else woods and cliffs change as the driver comes out among them', () => {
    // The far land's own shader sums, worked out from their nodes, against the game's plain functions.
    const paint = uniform(new Vector3()), lit = uniform(new Vector3()), n = uniform(new Vector3()), key = uniform(new Vector3()), sight = uniform(new Vector3()), sky = uniform(new Vector2(1, 1))
    const dusk = new FarDim(key), ground = dusk.groundSum(lit, paint, n, sight, sky), solid = dusk.standingSum(lit, paint, n, sky), crown = dusk.standingSum(lit, paint, n, sky, uniform(1))
    const relief = Number(nightGroundRelief.value)
    openGroundMinimumShape.value.set(Number(nightGroundOwnColour.value), relief)
    const PAINTS: Record<string, RGB> = { needles: [0.012, 0.03, 0.014], turf: [0.06, 0.1, 0.03], leaves: [0.42, 0.58, 0.1], rock: [0.3, 0.3, 0.3] }
    for (const recipe of DESTINATIONS) for (const height of [0.4, DUSK_FLOOR_FROM, 0.3, DIM_FROM, 0.1, 0.02, -0.03, -0.1, -0.5]) {
      const far = farRecipe({ recipe, seed: 7 }), look = Number(far.values['terrain.look'] ?? 0), kind = Number(far.values['terrain.kind'] ?? 0)
      const { light, exposure } = farSky(far, { sun: [Math.sqrt(1 - height * height), height, 0] }).sky, amount = dimAmount(height), air = Math.min(1, Math.max(0, farSkyParams(far).atmosphere ?? 1)), floored = Math.max(amount, duskGroundFloor(height, air))
      dusk.show(light); key.value.fromArray(light.key)
      // What the game sets for that world and that hour (Environment.ts, skyAccessNodes.ts).
      const strength = amount * Number(lightDimContrast.value) * moonlitDimShare(light.sunUp ? 0 : light.casts), reference = groundReference(look), target = openGroundTarget(Number(nightGroundMinimum.value), Number(caveMinimum.value))
      const least = Math.max(floored * exposedForShown(target, greyGrade(worldGrade(kind, look)), shownTone()) / exposure, 1e-9), tint = ([0, 1, 2] as const).map(c => openMinimumTint(c, light.sunUp ? 0 : light.casts)) as RGB, floor = least * luminance(tint)
      const above = luminance(light.fillSky) / Math.PI, below = luminance(light.fillGround) / Math.PI, star = light.sunUp ? 0 : luminance(light.keyLight) / Math.PI, level = above + star * NIGHT_SKY_DIR_Y
      // A low sun's hill shadow, and the moon's.
      const share = 0.4, moon = light.sunUp ? 1 : 1 - light.casts, shaded = above * share + star * moon * light.night[3] * NIGHT_SKY_DIR_Y
      sky.value.set(moon, share)
      const flat = Math.hypot(light.key[0], light.key[2]) || 1, toward: Vec3 = [light.key[0] / flat, 0, light.key[2] / flat]
      for (const face of [[0, 1, 0], toward, [-toward[0], 0, -toward[2]], [-0.6 * toward[0], 0.8, -0.6 * toward[2]]] as Vec3[]) for (const [name, colour] of Object.entries(PAINTS)) {
        const toKey = face[0] * light.key[0] + face[1] * light.key[1] + face[2] * light.key[2], pale = luminance(colour), at = `${name} on ${recipe}, sun ${height}, face ${face.map(v => v.toFixed(2)).join()}`
        const open = nightLightOnFace(face[1], toKey, above, below, star), there = nightLightOnFace(face[1], toKey, above * share, below * share, star * moon)
        paint.value.fromArray(colour); lit.value.fromArray(colour).multiplyScalar(there); n.value.fromArray(face); sight.value.set(-toward[2], 0, toward[0])
        const near = (got: number, want: number, what: string) => expect(Math.abs(got / want - 1), `${what}, ${at}: ${got} for ${want}`).toBeLessThan(1e-6)
        if (floored === 0) { for (const sum of [ground, solid, crown]) sumOf(sum).forEach((v, c) => near(v, colour[c] * there, 'by day')); continue }
        const shown = pale * dimGain(pale, reference, strength * DIM_GROUND_PART)
        near(luminance(sumOf(ground) as RGB), floor * nightGroundShown(pale, shown * open / floor, open > 0 ? there / open : 1, relief, nightReliefOnFace(face[1], open, level)), 'ground')
        const own = pale * dimGain(pale, reference, strength)
        sumOf(solid).forEach((v, c) => near(v, colour[c] / pale * dimShown(pale, there, tint[c] * least, reference, strength), 'standing'))
        sumOf(crown).forEach((v, c) => near(v, colour[c] / pale * (dimShown(pale, shaded, tint[c] * least, reference, strength) + own * (there - shaded)), 'a crown'))
      }
    }
  })

  it('looks out from the world\'s own arch site, above its sea', () => {
    const lines: string[] = [], faults: string[] = [], outlines: string[] = []
    const previous = params.snapshot('world')
    for (const recipe of DESTINATIONS) {
      const dest = { recipe, seed: canonicalSeed(recipe) }
      const w = buildFarWorld(dest)
      const [x, y, z] = w.site.pose.p
      expect(allFinite([x, y, z, ...w.site.pose.n, w.site.groundY])).toBe(true)
      // A viewpoint under the far sea would fill the opening with its underside.
      if (w.liquid.kind !== 'none') expect(y).toBeGreaterThan(w.liquid.level)
      // No drawn ground stands through the far deck: it did, and a dune lay across the threshold.
      const fine = buildFarFineMesh(w, x, z, w.site), deck = buildFarDeck(w, w.site), [nx, , nz] = w.site.pose.n
      expect(allFinite(fine.positions) && allFinite(deck.positions) && allFinite(deck.normals) && allFinite(deck.bed)).toBe(true)
      let through = 0
      for (let i = 0; i < fine.positions.length; i += 3) {
        const dx = fine.positions[i], dz = fine.positions[i + 2], along = dx * nx + dz * nz
        if (Math.abs(dx * nz - dz * nx) < ARCH_DECK_HALF_WIDTH && along < ARCH_DECK_FRONT && along > -ARCH_DECK_BACK && fine.positions[i + 1] > y - ARCH_OPENING_HEIGHT / 2) through++
      }
      if (through) faults.push(`${recipe}: ${through} points of ground stand through the far deck`)
      // The picture must be of the place the driver comes out at: the site the game itself finds in a
      // fresh public world of this kind, taken the game's own way, through the settings registry, with
      // the space bases a public world is played with. It was once 1.6 km off.
      applyPlanet(recipe, dest.seed, { source: 'preset', fresh: true })
      params.set('world.spaceBases', 2, 'preset')
      snapSeaLevel()
      const full = asPlayed(generateTerrain(dest.seed, currentTerrainSettings()))
      const real = archSite(archGroundOf(full, { level: worldLavaAltitude.value as number, frozen: params.get('world.seaFrozen')?.value === true }), recipe, dest.seed)
      if (recipe === 'ares') {
        const landing = archGroundOf(full, { level: Number(worldLavaAltitude.value), frozen: false }).landing
        full.worldArch = real
        finishRift(full, Number(worldLavaAltitude.value))
        expect(full.riftStart).toMatchObject({ x: landing.x, z: landing.z })
        const rocks = plantMarsRocks(full, new HeightSampler(full))
        expect(rocks.some(r => r.solid && inArchClearing(real, wrapCoord(r.x - x, full.size), wrapCoord(r.z - z, full.size), r.radius))).toBe(false)
      }
      const dx = wrapCoord(real.pose.p[0] - x, w.size), dz = wrapCoord(real.pose.p[2] - z, w.size)
      const turn = Math.acos(Math.max(-1, Math.min(1, real.pose.n[0] * w.site.pose.n[0] + real.pose.n[2] * w.site.pose.n[2]))) * 180 / Math.PI
      if (Math.hypot(dx, dz) > 1) faults.push(`${recipe}: the picture is ${Math.hypot(dx, dz).toFixed(1)} m from the world's own arch`)
      // And the hills must stand as high in the picture as they do on arrival. Every mountain near the
      // arch was once sliced off level, and sprang up to its true height as the driver came out.
      const R = farPlanetRadius(farRecipe(dest)), eye = y - ARCH_OPENING_HEIGHT / 2 + 2.3, half = (FAR_FINE_SIDE - 1) / 2, bearings = 720
      const drawn = { resolution: FAR_FINE_SIDE, size: half * 2 * FAR_FINE_CELL, cell: FAR_FINE_CELL, heights: new Float32Array(FAR_FINE_SIDE * FAR_FINE_SIDE).map((_, i) => fine.positions[i * 3 + 1]) }
      const inside = half * FAR_FINE_CELL - 1
      const pictured = skyline((a, b) => (Math.max(Math.abs(a), Math.abs(b)) < inside ? farHeightAt(drawn, a, b) : farHeightAt(w, x + a, z + b)), eye, R, bearings)
      const { gap, at } = outlineGap(pictured, skyline((a, b) => farHeightAt(full, x + a, z + b), eye, R, bearings), 4)
      if (gap > OUTLINE_LEEWAY) faults.push(`${recipe}: the hills in the picture are ${gap.toFixed(1)} degrees off the world's own at bearing ${at / 2}`)
      outlines.push(`${recipe} ${gap.toFixed(1)} at ${at / 2}`)
      lines.push(`${recipe} ${Math.hypot(dx, dz).toFixed(1)} m, ${(real.pose.p[1] - y).toFixed(1)} m up, turned ${turn.toFixed(0)} deg`)
    }
    params.applySnapshot(previous, 'preset'); snapSeaLevel()
    console.log('FAR-SITE far view against the game\'s own site, public seeds: ' + lines.join('; '))
    console.log('FAR-OUTLINE most the hills differ from the game\'s ground, degrees at bearing: ' + outlines.join('; '))
    expect(faults).toEqual([])
  }, 300_000)

  it('falls back to a known world for a recipe it does not know, instead of an empty opening', () => {
    const w = buildFarWorld({ recipe: 'no-such-world', seed: 1 })
    expect(allFinite(w.heights)).toBe(true)
  })
})

describe('world arch far skyline', () => {
  it('draws every kind of plant that stops a car, near and far: else a world stands without its biggest trees until it is driven into', () => {
    // Enough of one kind beside the way through that its plainest form is met too.
    const many = 600, trees = new Float32Array(many * TREE_STRIDE), missing: string[] = []
    for (const [name, species] of Object.entries(SPECIES)) {
      if (treeContact(species, 1, false) !== 'solid') continue
      for (let i = 0; i < many; i++) trees.set([70 + i % 40, 0, (Math.floor(i / 40) - 7) * 3, 1, species], i * TREE_STRIDE)
      const world = { trees, seed: 7, size: 4096, settings: archWorldSettings({ recipe: 'alpine', seed: 7 }) }
      const drawn = addFarPlants(new FarStandingBuilder(), world, { pose: { p: [0, 8, 0], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false }, Infinity, () => 0)
      if (drawn.length / 2 < many) missing.push(`${name}: ${drawn.length / 2} of ${many}`)
    }
    expect(missing).toEqual([])
  })

  it('stands each space base in the outline the game gives it', () => {
    // The player picks out a tower through the opening and drives in to find it. The far view builds
    // its own plain shapes, so a base that changes in the game must change here too.
    const faults: string[] = [], counts: string[] = []
    for (const [biome, look] of [['volcanic', 0], ['desert', 1], ['alpine', 2], ['archipelago', 3], ['ice', 4], ['moon', 5], ['swamp', 8]] as const) {
      for (const slot of [0, 1]) {
        const id = selectSpaceBaseArchetype(look, slot, 77), { plan, detail } = gardenDesign(biome, generateWorldSpaceBase(id, look, 77))
        const { bounds } = buildSpaceBaseGeometry(plan, 3, false, () => 0, detail)
        const m = new FarStandingBuilder()
        m.place(0, 0, 0, 0)
        addFarBase(m, plan)
        detail?.(m, plan, 2)
        const { positions } = m.finish(), low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity]
        for (let i = 0; i < positions.length; i++) { low[i % 3] = Math.min(low[i % 3], positions[i]); high[i % 3] = Math.max(high[i % 3], positions[i]) }
        // How far under the ground a footing goes is nobody's business: the top and the four sides.
        const off = Math.max(Math.abs(high[1] - bounds.max[1]), ...[0, 2].flatMap(k => [Math.abs(low[k] - bounds.min[k]), Math.abs(high[k] - bounds.max[k])]))
        if (off > 3) faults.push(`${biome} ${id}: ${off.toFixed(1)} m off`)
        counts.push(`${id} ${m.triangles}`)
      }
    }
    console.log('far base triangles: ' + counts.join(', '))
    expect(faults).toEqual([])
  })
})

describe('world arch threshold', () => {
  it('draws the far sill where the near sill is drawn, so far ground runs on from the doorway', () => {
    // A sight line down to the near sill must come down on the far one. When it did not, the near sill
    // hid the far deck and ground from 25 m off and the opening showed only sky.
    const out = { x: 0, y: 0, z: 0 }
    for (const nearRadius of [Infinity, 770, 500]) for (const farRadius of [Infinity, 770, 430]) for (const [nearSill, farSill] of [[4, 4], [60, 9]]) {
      for (const back of [8, 25, 60]) for (const over of [1.6, 4]) {
        const eye = nearSill + over
        curveOffsetAt(new Vector3(0, 0, 1 / nearRadius), 0, nearSill, back, out)
        const near = (eye - (nearSill + out.y)) / (back + out.z)
        const farOver = farEyeOverSill(near, back, farRadius, farSill)
        curveOffsetAt(new Vector3(0, 0, 1 / farRadius), 0, farSill, back, out)
        const far = (farOver - out.y) / (back + out.z)
        // Half a pixel at the default field of view, 800 rows.
        expect(Math.abs(far - near)).toBeLessThan(0.0007)
        if (nearRadius === farRadius && nearSill === farSill) expect(farOver).toBeCloseTo(over, 6)
      }
    }
  })
})

describe('world arch far threshold\'s stone', () => {
  it('is cut from the stone the real one is, on every world: the deck does not change colour as the driver comes out on it', () => {
    for (let look = 0; look < 10; look++) {
      const { position, normal, color, mark } = buildArchShape(0, { look, designation: 'A-1', groundDrop: 1, ground: () => -1 }).lods[0], stone = farDeckStone(look)
      let paving = 0
      for (let v = 0; v < mark.length; v++) {
        if (mark[v] !== MARK_STONE || normal[v * 3 + 1] < 0.99 || Math.abs(position[v * 3 + 1] + ARCH_OPENING_HEIGHT / 2) > 0.01) continue
        paving++
        for (let c = 0; c < 3; c++) expect(color[v * 3 + c], `look ${look}`).toBeCloseTo(stone[c], 4)
      }
      expect(paving, `look ${look}`).toBeGreaterThan(0)
    }
  })
})

describe('world arch far colours', () => {
  it('has the stars out at night and under no lit sky, turning with that world\'s sun', () => {
    for (const recipe of DESTINATIONS) for (const hour of [0, 12]) {
      const world = farRecipe({ recipe, seed: 7 }), { sun, stars, light } = farSky(world, { hour, place: [120, -80] }).sky
      const airless = world.id === 'moon' || Number(world.values['world.atmosphere'] ?? 1) <= 0
      // Over Fire's thin dark sky they are out by day as well.
      if (hour === 0 || airless || recipe === 'volcanic') expect(stars.gain, `${recipe} at ${hour}`).toBeGreaterThan(0)
      else expect(stars.gain, `${recipe} at ${hour}`).toBe(0)
      // Turned as the game turns them at that hour: out of step with it, the sky would turn at the hand-back.
      planetStarFrame(hour, Number(world.values['sun.tilt'] ?? sunTilt.def.default), Number(world.values['sun.azimuth'] ?? sunAzimuth.def.default)).forEach((v, i) => expect(stars.frame[i]).toBeCloseTo(v, 5))
      // Turned on between two paintings, they must not jump when the next one comes.
      farStarFrame(world, sun, [120, -80]).forEach((v, i) => expect(v).toBeCloseTo(stars.frame[i], 5))
      expect(allFinite([...stars.frame, ...stars.clear, ...light.cloud.light, ...light.cloud.sky])).toBe(true)
    }
  })

  it('matches the draw on the frame the sun changes and hands the arriving world its own shade', () => {
    const renderer = new WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new NodeFrame() }, getContext: () => null })
    const draw = vi.spyOn(RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const scene = new Scene(), camera = new PerspectiveCamera(), sun = { sunDirection: new Vector3(), openSky: 1 }
    const post = new PostChain({ quality: { postTier: 'base' } }, sun)
    let matched = NaN, connected = true
    const view = new FarView({ renderer: stubRenderer(), graded: () => connected, post: { get shadowToe() { return matched = post.shadowToe } }, worker: false, holdGround: true })
    const saved = params.snapshot('world'), setting = params.get('post.shadowToe')!.value
    const fire = { recipe: 'volcanic', seed: 982014 }, pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    try {
      params.set('post.shadowToe', 0.7)
      applyPlanet('swamp', 7, { source: 'preset', fresh: true })
      sun.sunDirection.set(1, 0, 0)
      view.setDestination(fire)
      // The setting sun passes 0.4 and reaches about 0.34. Both still belong to the same step.
      for (const y of [0.43, 0.419]) {
        view.setSun([Math.sqrt(1 - y * y), y, 0])
        for (let i = 0; i < 80; i++) view.update(camera, pose, 0.05)
      }
      post.render(renderer, scene, camera)
      expect(liveGrade.toe).toBe(0)
      expect(view['gradeThere'].toe).toBe(0.4)
      view.fill = 1
      applyPlanet(fire.recipe, fire.seed, { source: 'preset', fresh: true })
      sun.sunDirection.y = 0.419
      view.update(camera, pose, 0.016)
      post.render(renderer, scene, camera)
      expect(matched).toBe(liveGrade.toe)
      expect(liveGrade.toe).toBeCloseTo(0.34)
      expect(view['gradeHere']).toEqual(view['gradeThere'])
      expect(view['gradeHere'].toe).toBe(0.4)
      // The sun climbs. The picture must take this draw's toe before the post chain writes it.
      sun.sunDirection.y = 0.8
      sun.openSky = 6 / 7
      view.update(camera, pose, 0.016)
      post.render(renderer, scene, camera)
      expect(view['gradeHere'].toe).toBeCloseTo(liveGrade.toe)
      connected = false
      view.update(camera, pose, 0.016)
      expect([view['gradeHere'], view['gradeThere']]).toEqual([noGrade(), noGrade()])
    } finally {
      view.dispose(); post.dispose(); draw.mockRestore()
      params.set('post.shadowToe', setting)
      params.applySnapshot(saved, 'preset'); snapSeaLevel()
    }
  })

  it('keeps shade at the brightness of the arriving frame when only one sun is up', () => {
    // One dark grey exactly on a cube sample. Check the two sides through the game's display curve.
    const n = FAR_GRADE_SIDE, at = 2, grey = unpackFar(at / (n - 1))
    const fire = farRecipe({ recipe: 'volcanic', seed: 982014 }).values
    const day = shadowToeNow(0.7, 0.8)
    for (const [from, to] of [[0, day], [day, 0]]) {
      const grade = (toe: number) => worldGrade(Number(fire['terrain.kind'] ?? 0), Number(fire['terrain.look']), false, undefined, toe)
      const here = grade(from), there = grade(to), table = gradeCube(1, here, there)
      const i = 4 * at * (n * n + n + 1)
      const bent = toneMapped(1, [unpackFar(table[i]), unpackFar(table[i + 1]), unpackFar(table[i + 2])])
      const before = gradeDisplay(luminance(bent), { ...greyGrade(here), toe: from })
      const after = gradeDisplay(luminance(toneMapped(1, [grey, grey, grey])), { ...greyGrade(there), toe: to })
      expect(Math.abs(after - before) * 255).toBeLessThan(1)
    }
  })

  it('shows the far world in its own colours through this world\'s grade, and changes nothing once the two are one', () => {
    const grades = DESTINATIONS.map(recipe => { const { values } = farRecipe({ recipe, seed: 7 }); return worldGrade(Number(values['terrain.kind'] ?? 0), Number(values['terrain.look'])) })
    // As the picture's shader reads the cube: straight lines between its samples.
    const read = (cube: Float32Array, x: readonly number[]) => {
      const n = FAR_GRADE_SIDE, at = x.map(v => packFar(v) * (n - 1)), i = at.map(v => Math.min(n - 2, Math.floor(v))), out: [number, number, number] = [0, 0, 0]
      for (let k = 0; k < 8; k++) {
        const c = [k & 1, k >> 1 & 1, k >> 2], w = c.reduce((p, on, a) => p * (on ? at[a] - i[a] : 1 - at[a] + i[a]), 1), o = (((i[2] + c[2]) * n + i[1] + c[1]) * n + i[0] + c[0]) * 4
        for (let a = 0; a < 3; a++) out[a] += cube[o + a] * w
      }
      return out.map(unpackFar) as [number, number, number]
    }
    // A night sky, sand in the sun, rock in shade, a pale sky and grey ground, as light already exposed.
    const lights: [number, number, number][] = [[0.0085, 0.014, 0.027], [0.6, 0.33, 0.15], [0.09, 0.05, 0.035], [0.7, 0.85, 1.1], [0.18, 0.18, 0.18]]
    const apart = (a: readonly number[], b: readonly number[]) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0)
    grades.forEach((here, i) => grades.forEach((there, j) => {
      const cube = gradeCube(1, here, there)
      expect(allFinite(cube)).toBe(true)
      let before = 0, after = 0
      for (const x of lights) {
        const wanted = graded(there, toneMapped(1, x)), bent = read(cube, x)
        if (i === j) bent.forEach((v, a) => expect(v).toBeCloseTo(x[a], 2))
        before += apart(graded(here, toneMapped(1, x)), wanted)
        after += apart(graded(here, toneMapped(1, bent)), wanted)
      }
      if (i !== j) expect(after, `${DESTINATIONS[i]} looking into ${DESTINATIONS[j]}`).toBeLessThan(before / 2)
    }))
  })
})

describe('world arch far glass', () => {
  it("is Fire's own: its ground's colours, its roads' ash and its sky's return are the game's, and no other world has any: else the land turns another black as the driver comes out on it", () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true, curve: false })
    try {
      // Worked out beyond the reach of the close cuts, which need a pixel's own size.
      const at = uniform(new Vector3()), up = uniform(new Vector3(0, 1, 0)), big = uniform(0), mid = uniform(0), far = uniform(300), slope = uniform(0), foot = uniform(0.5), rocks = uniform(new Vector4(0, 0.5, 0, 0))
      const colour = (): number[] => runShader(() => (view as unknown as { glassGround(...v: unknown[]): { colour: unknown } }).glassGround(at, up, big, mid, far, slope, foot, rocks).colour)
      const game = (): { tone: number; broken: number } => {
        const { tone, flow } = fireGround(slope, rocks.g.mul(2).sub(1), uniform(0), big, mid, uniform(0), uniform(0), foot)
        return { tone: sumOf(tone)[0], broken: sumOf(flow.broken)[0] }
      }
      const look = fireGroundLook.colour
      for (const [steep, high, hollow, swell] of [[0, 40, 0.5, 0], [0, 40, 1, -1], [0.14, 40, 0, 0.6], [1, 40, 0.5, 0.3], [0, 0, 1, -1]]) {
        slope.value = steep; at.value.set(0, high, 0); rocks.value.set(0, hollow, 0, 0); big.value = mid.value = swell
        view['uSeaCut'].value = 0
        const { tone, broken } = game(), wall = steep > fireGroundLook.wallSlope[1] + 0.1, got = colour(), here = `slope ${steep}, ${high} m up, hollow ${hollow}`
        const layers = wall ? [look[PACK_ROLE_WALL]] : broken === 0 ? [look[high ? PACK_ROLE_COVER : PACK_ROLE_SHORE]] : broken === 1 ? [look[PACK_ROLE_LOOSE]] : look
        for (let c = 0; c < 3; c++) {
          expect(got[c], here).toBeGreaterThanOrEqual(Math.min(...layers.map(l => l[c])) * tone - 1e-9)
          expect(got[c], here).toBeLessThanOrEqual(Math.max(...layers.map(l => l[c])) * tone + 1e-9)
        }
      }
      rocks.value.set(0, 0.5, 1, 0)
      colour().forEach(v => expect(v).toBeCloseTo(FIRE_ASH, 9))
    } finally { view.dispose() }
    for (const recipe of DESTINATIONS) for (const height of [0.6, 0.1, -0.03, -0.5]) {
      const { light } = farSky(farRecipe({ recipe, seed: 7 }), { sun: [Math.sqrt(1 - height * height), height, 0] }).sky
      if (recipe !== 'volcanic') { expect(light.glass).toEqual([0, 0]); continue }
      // As the game counts its own light (Environment.ts).
      const sky = luminance(light.fillSky) / Math.PI, star = light.sunUp ? 0 : luminance(light.keyLight) / Math.PI
      expect(light.glass[0]).toBeCloseTo(fireSkyReturn({ sky, bounce: luminance(light.fillGround) / Math.PI, night: dimAmount(height), groundLight: sky + star * NIGHT_SKY_DIR_Y }), 9)
    }
  })
})

describe('world arch far day', () => {
  const at = (sun: [number, number, number]) => ({ sun, place: [120, -80] as const, plain: true, eye: 14, strength: 1 })

  it('comes out the same a step a frame as in one go, whatever else is worked out between, no step doing more than its share', () => {
    for (const recipe of ['volcanic', 'ice', 'moon']) {
      const world = farRecipe({ recipe, seed: 7 }), other = farRecipe({ recipe: 'desert', seed: 3 }), sun: [number, number, number] = [0.6, 0.25, -0.5]
      const whole = inOneGo(farDaySteps(world, at(sun), emptyFarDay()))
      const into = emptyFarDay(), was = into.dome.fill(NaN).slice(), steps = farDaySteps(world, at(sun), into)
      let last = steps.next(), written = 0, filled = 0, most = 0
      for (;;) {
        // The entries this step wrote: directions of the sky that changed, and places of the haze no longer empty.
        let sky = 0, haze = 0
        for (let i = 0; i < was.length; i += 3) if ([0, 1, 2].some(c => !Object.is(into.dome[i + c], was[i + c]))) sky++
        for (let i = 3; i < into.air.through.length; i += 4) if (into.air.through[i]) haze++
        most = Math.max(most, sky + haze - filled); written += sky; filled = haze
        was.set(into.dome)
        if (last.done) break
        // Another world's sky, as the far ground's own generation asks for one where there is no worker.
        farSky(other, { hour: 5 })
        last = steps.next()
      }
      expect(most, recipe).toBeLessThanOrEqual(FAR_DAY_SHARE)
      expect(written, recipe).toBeGreaterThanOrEqual(FAR_SKY_AZ * FAR_SKY_EL)
      expect(filled, recipe).toBe(into.air.through.length / 4)
      expect(last.value, recipe).toEqual(whole)
    }
  })

  it('shows each day whole or not at all, and keeps up with a sun that never rests', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    const held = view as unknown as { skyTex: { image: { data: Uint16Array } }; airTex: Record<'through' | 'shade' | 'glow', { image: { data: Uint16Array } }>; uSun: { value: Vector3 } }
    const onShow = () => ({
      sky: held.skyTex.image.data.join(), haze: (['through', 'shade', 'glow'] as const).map(k => held.airTex[k].image.data.join()).join('|'), sun: held.uSun.value.toArray().join(),
    })
    let shown = onShow()
    /** Run frames; the days that came on show in them. Sky, haze and sun must all change on one frame, or none of them. */
    const run = (frames: number): (typeof shown)[] => {
      const days: (typeof shown)[] = []
      for (let i = 0; i < frames; i++) {
        view.update(camera, pose, 0.016)
        const now = onShow(), changed = [now.sky !== shown.sky, now.haze !== shown.haze, now.sun !== shown.sun]
        expect(new Set(changed).size, `sky, haze, sun changed: ${changed}`).toBe(1)
        if (changed[0]) days.push(now)
        shown = now
      }
      return days
    }
    const unit = (x: number, y: number, z: number): [number, number, number] => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l] }
    const noon = unit(0.2, 0.9, 0.1), low = unit(0.9, 0.2, 0.3), dusk = unit(-0.9, 0.1, 0.2)
    const isUnder = (day: typeof shown, sun: number[]) => day.sun.split(',').forEach((v, i) => expect(Number(v)).toBeCloseTo(sun[i], 9))
    // A sun that comes before a world's first day is on show: that day is under it, and there is no other.
    view.setDestination({ recipe: 'desert', seed: 7 })
    expect(run(4)).toEqual([])
    view.setSun(dusk)
    const first = run(60)
    expect(first).toHaveLength(1)
    isUnder(first[0], dusk)
    // After that a sun that changes halfway waits for the day under way. Both are shown, each what it is by itself.
    view.setSun(noon)
    expect(run(4)).toEqual([])
    view.setSun(low)
    const both = run(60)
    expect(both).toHaveLength(2)
    isUnder(both[0], noon); isUnder(both[1], low)
    view.setSun(noon)
    expect(run(60)).toEqual([both[0]])
    view.setSun(low)
    expect(run(60)).toEqual([both[1]])
    // Suns that come faster than a day is worked out: the picture still moves on, and ends under the last.
    let moved = 0, last = low
    for (let i = 0; i < 10; i++) { last = unit(0.9 - i * 0.1, 0.3, 0.3); view.setSun(last); moved += run(10).length }
    expect(moved).toBeGreaterThan(1)
    run(60)
    isUnder(shown, last)
    // Another world halfway: the day under way is dropped.
    view.setSun(dusk)
    expect(run(4)).toEqual([])
    view.setDestination({ recipe: 'ice', seed: 7 })
    expect(run(60)).toHaveLength(1)
    // Under the cover it is made whole at once: the first frame that may show it does.
    view.setDestination({ recipe: 'volcanic', seed: 7 })
    view.setSun(noon)
    expect(run(10)).toEqual([])
    view.warm()
    expect(run(1)).toHaveLength(1)
    view.dispose()
  })
})

describe('world arch far sun, stars and planets', () => {
  const site: ArchSite = { pose: { p: [310, 40, -520], n: [0.6, 0, 0.8], up: [0, 1, 0] }, groundY: 33, wet: false }, pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
  type Inside = { planets: FarPlanets; farEye: Vector3; turn: Matrix3 } & Record<'uOpenSun' | 'uSun' | 'uKey', { value: Vector3 }> & { uStarTurn: { value: Matrix3 }; uHill: { value: Vector4 } }
  /** The opening onto a world, and that world entered: what its own sky holds for an eye there, as `Environment.ts` asks for it. */
  const onto = (recipe: string) => {
    const dest = { recipe, seed: 7 }, view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_PAINTED, worker: false, holdGround: true }), camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    view.setDestination(dest, site)
    applyPlanet(recipe, dest.seed, { source: 'preset', fresh: true })
    const real = (eye: Vector3, now: number, planetHour = archHour(dest, now)) => {
      const at = { longitude: 0, latitude: 0 }
      solarCoordinates(eye.x, eye.z, tileSize(currentTerrainSettings().planetSize), sunSpatialScale.value, sunTilt.value, at)
      const hour = wrapHour(planetHour + at.longitude * 12 / Math.PI), latitude = at.latitude * 180 / Math.PI, sun: Vec3 = [0, 0, 0]
      const bodies = surfaceSky(currentPlanet().id, now, hour, latitude, sunAzimuth.value, sun, at.longitude)
      return { bodies, sun, stars: planetStarFrame(planetHour, sunTilt.value, sunAzimuth.value) }
    }
    return { dest, view, camera, inside: view as unknown as Inside, real }
  }
  let clock = 1_798_000_000
  beforeAll(() => { setDayClock(() => clock) })
  afterAll(() => { setDayClock(roomSeconds) })

  it('shows the smaller sun and dims the setting disc only through the opening onto Rift', () => {
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    camera.position.set(0, 6.5, 25); camera.updateMatrixWorld()
    for (const recipe of DESTINATIONS) {
      const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_PAINTED, queue: new FarWorldQueue(), worker: false, holdGround: true })
      view.setDestination({ recipe, seed: 7 })
      const mars = recipe === 'ares', [cos, edge] = sunDiscShape(marsSunScale(mars, skyMarsSunSize.def.default))
      for (const y of [0.85, 0.03]) {
        view.setSun([Math.sqrt(1 - y * y), y, 0])
        view.update(camera, pose, 0.016)
        const disc = (view as unknown as { uDiscShape: { value: Vector3 } }).uDiscShape.value
        expect(disc.toArray(), recipe).toEqual([cos, edge * SUN_DISC_EDGE, 40 * marsSunsetDisc(mars, y, skyMarsSunsetDepth.def.default)])
      }
      view.dispose()
    }
  })

  it('sees distant ground through the same dust as on arrival, high sun and low', () => {
    for (const recipe of DESTINATIONS) for (const y of [0.85, 0.03]) {
      const world = farRecipe({ recipe, seed: 7 }), { sky } = farSky(world, { sun: [Math.sqrt(1 - y * y), y, 0] })
      const seen = farAir(world, sky, 15, 0).aerial
      const air = farAtmo(world)
      if (!air) { expect(seen).toBeNull(); continue }
      applyPlanet(recipe, 7, { source: 'preset', fresh: true })
      const dust = marsDustOptics(recipe === 'ares', sky.sun[1], {
        warmth: skyMarsDustWarmth.value, blueNoon: skyMarsBlueNoon.value, blueLow: skyMarsBlueLow.value,
        tightness: skyMarsBlueTightness.value, spread: skyMarsDustSpread.value,
      })
      const real = updateAerialLive({ ...air, dust }, farSkyParams(world), sky.sun[1], 15, aerialScattering.value > 0.5,
        aerialRayleigh.value, aerialMie.value, true, structuredClone(aerialLive))
      expect(seen?.tauM, recipe).toEqual(real.on ? real.tauM : undefined)
    }
  })

  it('is as dark behind a low sun, and as light toward it, as the game\'s own sky there, whatever light the near world is in', () => {
    const was = { lightSpread: terminatorLive.lightSpread, duskLift: terminatorLive.duskLift }
    try {
      for (const recipe of ['desert', 'ares', 'ice'] as const) for (const y of [0.1, 0.02]) {
        const world = farRecipe({ recipe, seed: 7 }), sun: [number, number, number] = [Math.sqrt(1 - y * y), y, 0], p = farSkyParams(world)
        terminatorLive.lightSpread = 1; terminatorLive.duskLift = 0
        const { fog, dust } = farSky(world, { sun }).sky
        // The near world's, as the picture is made.
        terminatorLive.lightSpread = 0.5; terminatorLive.duskLift = 3
        expect(farSky(world, { sun }).sky.fog, recipe).toEqual(fog)
        // And the far one's, as `Environment.ts` sets them there.
        applyPlanet(recipe, 7, { source: 'preset', fresh: true })
        const air = farAtmo(world)!
        terminatorLive.lightSpread = 1 / terminatorSpread(skyTerminatorScale.value, skyTerminatorScaleFrom.value, ATMO_EYE_HEIGHT, air.shape.height)
        terminatorLive.duskLift = duskLiftAtSun(skyDuskSkyLift.value, y)
        const own = { ...air, dust, local: 1, lightSpread: undefined, duskLift: undefined }
        const real = horizonColors(sun, p, undefined, (d, s, q, out) => planetarySkyRadiance(d, s, ATMO_EYE_HEIGHT, own, q, out))
        for (const side of ['away', 'side'] as const) fog[side].forEach((v, i) => expect(v / Math.max(real[side][i], 1e-4), `${recipe} ${side}`).toBeCloseTo(1, 4))
      }
    } finally { Object.assign(terminatorLive, was) }
  })

  // One that is missing, or in another place, jumps into the sky as the driver comes through.
  it('has the sun, the stars and every planet and moon over its horizon where the next world shows them, as large and as full', () => {
    let framed = 0
    for (const recipe of DESTINATIONS) {
      const { dest, view, camera, inside: { planets, farEye, turn, uOpenSun, uStarTurn }, real } = onto(recipe)
      let over = 0
      for (let k = 0; k < 60; k++) {
        clock += 97
        view.setSun(archSun(dest, archHour(dest, clock), site.pose.p))
        camera.position.set(Math.sin(k) * 8, 2 + k % 9, 2 + (k * 7) % 31); camera.lookAt(0, 7 + k % 5, 0)
        // Held over the screen, as in a crossing, it may look anywhere.
        view.fill = k % 3 === 2 ? 1 : 0
        if (view.fill) camera.rotateY(k)
        camera.updateMatrixWorld()
        for (let i = 0; i < (k ? 1 : 100); i++) view.update(camera, pose, 0.016)
        const back = turn.clone().transpose(), there = real(farEye, clock)
        // The light on the land and in the sky is worked out from the ring's own place: the sun the game has for a player standing there.
        const lit = real(new Vector3(...site.pose.p), clock).sun
        archSun(dest, archHour(dest, clock), site.pose.p).forEach((v, i) => expect(v, `the light of ${recipe}'s sun`).toBeCloseTo(lit[i], 6))
        there.sun.forEach((v, i) => expect(uOpenSun.value.toArray()[i], `${recipe}'s sun`).toBeCloseTo(v, 6))
        // The stars' own axes, each toward one star: where the opening's shader looks for it.
        const stars = uStarTurn.value.clone().multiply(back).transpose().toArray()
        there.stars.forEach((v, i) => expect(stars[i], `${recipe}'s stars`).toBeCloseTo(v, 6))
        for (const body of there.bodies) {
          if (body.direction[1] + Math.sin(body.radius) <= 0) continue
          const mine = planets.bodies.find(b => b.id === body.id), named = `${recipe} shows ${body.id}`
          expect(mine, named).toBeDefined(); over++
          body.direction.forEach((v, i) => expect(mine!.direction[i], named).toBeCloseTo(v, 6))
          expect(mine!.radius, named).toBeCloseTo(body.radius, 6); expect(mine!.phase, named).toBeCloseTo(body.phase, 6)
          // And it is drawn wherever the sight line to it is on the screen and, unless the view fills that, goes through the ring.
          const sight = new Vector3(...body.direction).applyMatrix3(back), on = sight.clone().add(camera.position).project(camera)
          if (Math.abs(on.x) > 1 || Math.abs(on.y) > 1 || sight.dot(camera.getWorldDirection(new Vector3())) <= 0) continue
          const met = sight.clone().multiplyScalar(camera.position.z / -sight.z).add(camera.position)
          if (view.fill === 0 && (sight.z >= 0 || Math.hypot(met.x, met.y - pose.p[1] - ARCH_RING_CENTRE_Y) > ARCH_RING_RADIUS)) continue
          expect(planets.shown.map(b => b.id), named).toContain(body.id); framed++
        }
      }
      expect(over, recipe).toBeGreaterThan(0)
      view.dispose()
    }
    expect(framed).toBeGreaterThan(0)
  })

  // Alpine's sky has its own moon alone and every other world's its neighbours too: read off the wrong one, they come into the sky, or leave it, at the crossing.
  it("has the next world's planets and not those of the world it is seen from", () => {
    for (const [from, to] of [['alpine', 'moon'], ['alpine', 'desert'], ['ice', 'alpine']]) {
      const { dest, view, camera, inside: { planets, farEye }, real } = onto(to)
      applyPlanet(from, 7, { source: 'preset', fresh: true })
      view.setSun(archSun(dest, archHour(dest, clock), site.pose.p))
      camera.position.set(0, 3, 9); camera.updateMatrixWorld()
      for (let i = 0; i < 100; i++) view.update(camera, pose, 0.016)
      const shown = planets.bodies.map(b => b.id)
      applyPlanet(to, 7, { source: 'preset', fresh: true })
      expect(shown, `${to} from ${from}`).toEqual(real(farEye, clock).bodies.map(b => b.id))
      view.dispose()
    }
  })

  // The arch looks at that world's sun four times a second, in which a planet moves more than a pixel.
  it('moves them as the sky moves, and not in ticks, between two looks at the sun', () => {
    const { dest, view, camera, inside: { planets, farEye, uOpenSun, uSun, uKey, uHill }, real } = onto('ice')
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    for (let frame = 0; frame < 160; frame++) {
      clock += 1 / 60
      if (frame % 15 === 0) view.setSun(archSun(dest, archHour(dest, clock), site.pose.p))
      view.update(camera, pose, 1 / 60)
      if (frame < 100) continue
      const pixel = 60 / 1080 * Math.PI / 180
      real(farEye, clock).bodies.forEach((body, i) => expect(Math.hypot(...body.direction.map((v, c) => v - planets.bodies[i].direction[c])), `frame ${frame}, ${body.id}`).toBeLessThan(pixel / 2))
    }
    // The sky goes with the driver. The light on the land does not, or it would crawl over the ground before them.
    for (let i = 0; i < 400; i++) view.update(camera, pose, 1 / 60)
    const onLand = () => [...uSun.value.toArray(), ...uKey.value.toArray(), ...uHill.value.toArray()], land = onLand(), sun = uOpenSun.value.clone()
    for (let i = 0; i < 30; i++) { camera.position.x += 0.4; camera.updateMatrixWorld(); view.update(camera, pose, 1 / 60) }
    expect(onLand()).toEqual(land)
    expect(uOpenSun.value.angleTo(sun)).toBeGreaterThan(0.001)
    view.dispose()
  })

  // The world being entered has a clock of its own, on which a night passes more than twice as fast. After a hold of three seconds its sky stood two degrees on.
  it('goes on with the entered world while a driver is held, so nothing in the sky jumps as the picture gives way', () => {
    const pixel = 60 / 1080 * Math.PI / 180
    try {
      for (const recipe of ['ice', 'moon']) for (const part of [0, 0.25, 0.5]) {
        const { dest, view, camera, inside: { planets, farEye, uOpenSun }, real } = onto(recipe), day = planetDayLength(recipe)
        clock = Math.ceil(clock / day) * day + day * part
        skyClock.now = skyClock.hour = NaN
        camera.position.set(0, 3, 9); camera.updateMatrixWorld()
        const off = (hour?: number) => { const there = real(farEye, clock, hour); return Math.max(uOpenSun.value.angleTo(new Vector3(...there.sun)), ...there.bodies.map((body, i) => Math.hypot(...body.direction.map((v, c) => v - planets.bodies[i].direction[c])))) }
        for (let frame = 0; frame < 120; frame++) {
          clock += 1 / 60
          if (frame % 15 === 0) view.setSun(archSun(dest, archHour(dest, clock), site.pose.p))
          view.update(camera, pose, 1 / 60)
        }
        const hour = archHour(dest, clock), since = clock
        view.fill = 1
        for (let frame = 0; frame < 180; frame++) {
          clock += 1 / 60
          skyClock.now = clock; skyClock.hour = hourAt(hour, since, day, clock)
          view.update(camera, pose, 1 / 60)
          expect(off(skyClock.hour), `${recipe} at ${part} of its day, held for ${frame} frames`).toBeLessThan(pixel / 2)
        }
        // A room somebody is in answers with an hour of its own, and another with a world of its own. The held picture cuts to neither, and does not start again from the plane.
        const sun = uOpenSun.value.clone()
        for (let frame = 0; frame < 60; frame++) {
          clock += 1 / 60
          skyClock.now = clock; skyClock.hour = wrapHour(hourAt(hour, since, day, clock) + 5)
          if (frame === 30) applyPlanet('desert', 7, { source: 'preset', fresh: true })
          view.update(camera, pose, 1 / 60)
          expect(uOpenSun.value.angleTo(sun), `${recipe}, ${frame} frames after its room answered`).toBeLessThan(pixel)
          sun.copy(uOpenSun.value)
        }
        view.dispose()
      }
    } finally { skyClock.now = skyClock.hour = NaN }
  })
})

describe('world arch far light', () => {
  it('slides from one day to the next with every part of it going one way, and ends on that day itself', () => {
    const dayOf = (sun: [number, number, number]) => { const out = emptyFarHour(); readFarHour(inOneGo(farDaySteps(farRecipe({ recipe: 'desert', seed: 7 }), { sun, place: [0, 0], plain: true, eye: 14, strength: 1 }, emptyFarDay())), out); return out }
    // Over dusk, where the night's light takes over from the sun's.
    const unit = (x: number, y: number, z: number): [number, number, number] => { const l = Math.hypot(x, y, z); return [x / l, y / l, z / l] }
    const a = dayOf(unit(1, 0.06, 0.08)), b = dayOf(unit(1, -0.07, 0.08)), at = emptyFarHour(), sky = new Uint16Array(a.sky.length), worst = { haze: 0, number: 0 }
    copyFarHour(a, at)
    const signed = (h: number) => (h & 0x8000 ? -(h & 0x7fff) : h), outside = (v: number, p: number, q: number) => Math.max(0, Math.min(p, q) - v, v - Math.max(p, q))
    for (let step = 1; step <= 8; step++) {
      slideAir(a.air, b.air, step / 8, at.air); slideNumbers(a.at, b.at, step / 8, at.at); slideSky(a.sky, b.sky, step / 8, sky)
      for (const part of ['through', 'shade', 'glow'] as const) at.air[part].forEach((v, i) => { worst.haze = Math.max(worst.haze, outside(signed(v), signed(a.air[part][i]), signed(b.air[part][i]))) })
      // Directions keep their length instead.
      for (const [name, list] of Object.entries(at.at) as [keyof typeof at.at, number[]][]) if (!['sun', 'key', 'bearing'].includes(name)) list.forEach((v, i) => { worst.number = Math.max(worst.number, outside(v, a.at[name][i], b.at[name][i])) })
      expect(Math.hypot(...at.at.sun)).toBeCloseTo(1, 6)
      expect(allFinite(Object.values(at.at).flat()), `at ${step / 8}`).toBe(true)
    }
    expect(worst.haze).toBe(0)
    expect(worst.number).toBeLessThan(1e-9)
    expect(at.at).toEqual(b.at)
    expect(at.air).toEqual(b.air)
  })

  it('is painted a piece a frame, shows no land and no light by halves, and waits while a crossing is close', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_PAINTED, worker: false })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000)
    let pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const stand = (z: number) => { camera.position.set(0, 3, z); camera.lookAt(0, 6, 0); camera.updateMatrixWorld() }
    const shown = view as unknown as { uLand: { value: number }; uOpenSide: { value: Vector3 } }
    /** Frames until `done`, or `most` of them. A frame that paints more than one piece is a phone standing still. */
    const run = (most: number, done = () => false): void => {
      for (let i = 0; i < most && !done(); i++) {
        const before = view.stats.pieces
        view.update(camera, pose, 1 / 60)
        expect(view.stats.pieces - before).toBeLessThanOrEqual(1)
      }
    }
    /** The light in the opening's sky, by its horizon. Where its sun, stars and planets stand is each frame's own. */
    const light = () => shown.uOpenSide.value.toArray(), lit = (as: number[]) => light().forEach((v, i) => expect(v).toBeCloseTo(as[i], 9))
    const morning = [0.6, 0.64, 0.48] as const, later = [0.48, 0.8, 0.36] as const
    stand(20)
    view.setDestination({ recipe: 'desert', seed: 7 })
    run(20_000, () => view.ready)
    expect(view.ready).toBe(true)
    run(100, () => shown.uLand.value > 0)
    expect(view.stats.pieces).toBe(FAR_PAINT_PIECES)
    run(300, () => view.settled)
    // The sky keeps the old light until the land has the new one to go with it.
    const was = light()
    view.setSun(morning)
    run(300, () => light().join() !== was.join())
    expect(view.stats.pieces).toBe(FAR_PAINT_PIECES * 2)
    run(300, () => view.settled)
    const asMorning = light()
    expect(asMorning).not.toEqual(was)
    // On the way in, held, and while the new world builds: none of it. Then all of it.
    view.setSun(later)
    for (const seconds of [1.5, 0]) { view.crossingIn = seconds; run(150) }
    expect(view.stats.pieces).toBe(FAR_PAINT_PIECES * 2)
    lit(asMorning)
    view.crossingIn = null
    run(300, () => view.settled)
    expect(view.stats.pieces).toBe(FAR_PAINT_PIECES * 3)
    expect(light()).not.toEqual(asMorning)
    // Round to the other side: its land is another picture, and none of it shows until it is whole.
    view.setSide(false); pose = { ...pose, n: [0, 0, -1] }; stand(-20)
    run(1)
    expect(shown.uLand.value).toBe(0)
    run(100, () => shown.uLand.value > 0)
    expect(view.stats.pieces).toBe(FAR_PAINT_PIECES * 4)
    // Under a cover nothing is left for later.
    view.setSun(morning)
    view.warm()
    expect(view.settled).toBe(true)
    lit(asMorning)
    view.dispose()
  })
})

describe('world arch far ground', () => {
  for (const approaching of [false, true]) it(approaching
    ? 'leaves an old planet for the free room’s sky as soon as the driver approaches'
    : 'keeps the planet on show until the free room’s own ground and day are ready', () => {
    const first = { recipe: 'moon', seed: 7, nameSeed: 20, preferredRoom: 'public-moon#2' }
    const next = { recipe: 'moon', seed: 8, nameSeed: 21, preferredRoom: 'public-moon' }
    const queue = new FarWorldQueue()
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, queue })
    const destinations = [first]
    const arch = Object.assign(Object.create(WorldArch.prototype), { arch: {}, front: true, destinations, view }) as WorldArch
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    const frame = () => view.update(camera, pose, 1 / 60)
    try {
      view.setDestination(first)
      for (let i = 0; i < 20_000 && !view.settled; i++) frame()
      expect(view.ready).toBe(true)
      const site = arch.farSite()
      const old = view.farPlants
      view.setDestination(destinations[0] = next)
      expect(arch.destination()).toEqual(next)
      expect(arch.farSite()).toBe(null)
      expect(view.ready).toBe(false)
      frame()
      expect(view.pictured).toEqual(first)
      expect(view.farPlants).toBe(old)
      if (approaching) {
        view.crossingIn = 2
        frame()
        expect(view.pictured).toEqual(next)
        expect(view.farPlants).toBe(null)
      }
      for (let i = 0; i < 20_000 && !view.ready; i++) {
        if (!approaching && view.farPlants !== old) throw new Error('the old ground went away before its replacement')
        frame()
      }
      expect(view.pictured).toEqual(next)
      expect(view.ready).toBe(true)
      expect(arch.farSite()).not.toBe(site)
      const ground = view.farPlants
      view.setDestination(destinations[0] = { ...first, seed: next.seed })
      expect(arch.destination()?.preferredRoom).toBe(first.preferredRoom)
      expect(view.ready).toBe(true)
      expect(view.farPlants).toBe(ground)
    } finally { view.dispose(); queue.dispose() }
  })

  it('comes in under its own sun, whether its arch\'s place is handed in or found', () => {
    const dest = { recipe: 'moon', seed: 7 }, sun = [0.6, 0.64, 0.48] as const
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    let found: FarView['farSite'] = null
    for (const place of ['found', 'handed in']) {
      const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false })
      view.setDestination(dest, found)
      let told = false
      for (let i = 0; i < 20_000 && !view.ready; i++) {
        view.update(camera, pose, 0.016)
        // As the arch does it: the sun is known only once the far arch's place is.
        if (!told && view.farSite) { told = true; view.setSun(sun) }
      }
      expect(view.ready, place).toBe(true)
      const lit = (view as unknown as { uSun: { value: Vector3 } }).uSun.value.toArray()
      lit.forEach((v, i) => expect(v, place).toBeCloseTo(sun[i], 9))
      found = view.farSite
      view.dispose()
    }
  })

  it('lies in a hill\'s shade where that world\'s own ground does, and in none where the player has it off', () => {
    // On Fire a driver came out on ground half as bright as the picture of it, for the hill beside the arch.
    const dest = { recipe: 'volcanic', seed: canonicalSeed('volcanic') }, previous = params.snapshot('world'), on = landShadow.value
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false })
    const drawn = view as unknown as { shade: { tex: { image: { data: Uint16Array } }; work: { sweeps: number } }; uHill: { value: Vector4 } }
    /** Frames until the picture rests under a sun so many degrees up. */
    const under = (degrees: number): [number, number, number] => {
      const up = degrees * Math.PI / 180, sun: [number, number, number] = [Math.cos(up) * 0.8, Math.sin(up), Math.cos(up) * 0.6]
      view.setSun(sun)
      for (let i = 0; i < 20_000 && !view.settled; i++) view.update(camera, pose, 0.016)
      expect(view.settled).toBe(true)
      return sun
    }
    try {
      view.setDestination(dest)
      under(40)
      // The world itself, made and lit the game's own way.
      applyPlanet(dest.recipe, dest.seed, { source: 'preset', fresh: true })
      params.set('world.spaceBases', 2, 'preset')
      snapSeaLevel()
      const real = asPlayed(generateTerrain(dest.seed, currentTerrainSettings())), land = { size: real.size, heightAt: (x: number, z: number) => farHeightAt(real, x, z), onRegenerate: () => () => {} }
      updateCurve(new Vector3(), real.size)
      const own = createTerrainShade(land), ground = sampleShadeGround(land)
      for (const degrees of [22, 8]) {
        const [x, y, z] = under(degrees), { x: taken, z: soft, w: span } = drawn.uHill.value
        own.cast({ x, y, z }, 1, true)
        /** The share of the sun on the ground of a cell, from the newest sweep in a texture. */
        const sunOn = (data: Uint16Array, i: number, amount: number, high: number, wide: number): number =>
          landSunlightAt(DataUtils.fromHalfFloat(data[i * 4 + 3]), DataUtils.fromHalfFloat(data[i * 4 + 2]) - ground[i], ground[i], ground[i], high, amount, wide)
        const amount = landShadowAmount(landShadow.value, landShadowStrength.value, y, shaftLook().land), high = landShadowSoftHeight(landShadowSoftness.value, y), wide = landEdgeSpan(landShadowSoftness.value, y)
        let worst = 0, dark = 0, bright = 0
        for (let i = 0; i < ground.length; i++) {
          const world = sunOn(own.state.data, i, amount, high, wide)
          worst = Math.max(worst, Math.abs(sunOn(drawn.shade.tex.image.data, i, taken, soft, span) - world))
          if (world < 0.5) dark++
          if (world === 1) bright++
        }
        expect(worst, `sun ${degrees} degrees up`).toBeLessThan(0.01)
        expect(Math.min(dark, bright), `sun ${degrees} degrees up`).toBeGreaterThan(0)
      }
      own.dispose()
      const swept = drawn.shade.work.sweeps
      landShadow.value = 0
      under(30)
      expect(drawn.uHill.value.x).toBe(0)
      expect(drawn.shade.work.sweeps).toBe(swept)
    } finally {
      landShadow.value = on
      params.applySnapshot(previous, 'preset'); snapSeaLevel(); updateCurve(new Vector3(), 0)
      view.dispose()
    }
  })
})

describe('world arch opening and tiers', () => {
  it('covers the whole opening and stays inside the stone round it', () => {
    const o = buildFarOpening(), at = (v: number) => [o.positions[v * 3], o.positions[v * 3 + 1]] as const, count = o.positions.length / 3
    expect(allFinite(o.positions)).toBe(true)
    for (let v = 0; v < count; v++) {
      const [x, y] = at(v)
      expect(Math.hypot(x, y - ARCH_RING_CENTRE_Y)).toBeLessThanOrEqual(ARCH_RING_RADIUS + FAR_OPENING_MARGIN + 1e-5)
      expect(y).toBeGreaterThanOrEqual(-ARCH_OPENING_HEIGHT / 2 - FAR_OPENING_MARGIN - 1e-5)
      expect(o.positions[v * 3 + 2]).toBe(0)
    }
    // Between two columns the sheet's edges are straight: above, below and to the sides they must clear the opening, or a sliver of this world shows.
    const cols = o.positions.findIndex((_, i) => i % 3 === 0 && i > 0 && o.square[i / 3 * 2] === -1) / 3, top = count - cols
    for (let i = 0; i < cols - 1; i++) for (let k = 0; k <= 16; k++) {
      const f = k / 16, x = at(i)[0] + (at(i + 1)[0] - at(i)[0]) * f
      if (Math.abs(x) > ARCH_RING_RADIUS) continue
      expect(at(top + i)[1] + (at(top + i + 1)[1] - at(top + i)[1]) * f).toBeGreaterThan(archOpeningOutlineTop(x))
      expect(at(i)[1] + (at(i + 1)[1] - at(i)[1]) * f).toBeLessThan(archOpeningOutlineBottom(x))
    }
    expect(at(0)[0]).toBeLessThan(-ARCH_RING_RADIUS); expect(at(cols - 1)[0]).toBeGreaterThan(ARCH_RING_RADIUS)
    // In its frame and at every step to the whole screen no triangle turns its back, which would leave a hole in the view.
    for (const open of [0, 0.5, 1]) for (let i = 0; i < o.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => { const v = o.indices[i + k], [x, y] = at(v); return [x + (o.square[v * 2] * 40 - x) * open, y + (o.square[v * 2 + 1] * 25 - y) * open] })
      expect((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).toBeGreaterThanOrEqual(open ? 1e-6 : -1e-6)
    }
    expect(Math.max(...o.indices)).toBeLessThan(count)
  })

  it('draws the far world with a pixel for each the opening covers, and shows the part it drew', () => {
    const screen = { x: 1920, y: 1080 }
    const renderer = Object.assign(stubRenderer(), { getDrawingBufferSize: (to: { set(x: number, y: number): unknown }) => to.set(screen.x, screen.y) })
    const view = new FarView({ renderer, tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true, curve: false })
    const camera = new PerspectiveCamera(60, screen.x / screen.y, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const { plane, uPart } = view as unknown as { plane: RenderTarget; uPart: { value: { x: number; y: number } } }
    const look = (x: number, z: number): void => { camera.position.set(x, 3, z); camera.lookAt(0, 6.5, 0); camera.updateMatrixWorld(); view.update(camera, pose, 1 / 60) }
    const place = (x: number): number => new Vector3(x, 6.5, 0).project(camera).x * screen.x / 2
    view.setDestination({ recipe: 'desert', seed: 7 })
    const sizes: string[] = []
    for (const [x, z] of [[0, 120], [0, 60], [40, 40], [0, 20], [12, 12], [0, 30], [0, 90]]) {
      look(x, z)
      const { drawnWide, drawnHigh } = view.stats, covers = Math.abs(place(ARCH_OPENING_WIDTH / 2) - place(-ARCH_OPENING_WIDTH / 2))
      sizes.push(`${Math.hypot(x, z).toFixed(0)} m ${drawnWide}x${drawnHigh} for ${covers.toFixed(0)}`)
      // Fewer, and the far world is a blur in a sharp ring.
      expect(drawnWide).toBeGreaterThanOrEqual(Math.min(plane.width, Math.floor(covers)))
      // Read from another part than was drawn, it is shifted, or stretched, or empty at an edge.
      expect([plane.viewport.x, plane.viewport.y, plane.viewport.z, plane.viewport.w]).toEqual([0, 0, drawnWide, drawnHigh])
      expect([uPart.value.x * plane.width, uPart.value.y * plane.height].map(Math.round)).toEqual([drawnWide, drawnHigh])
      // A camera that breathes at rest does not change the picture's grain back and forth.
      const grains = new Set([`${drawnWide}x${drawnHigh}`])
      for (let i = 0; i < 8; i++) { look(x, z * (i % 2 ? 1.01 : 0.99)); grains.add(`${view.stats.drawnWide}x${view.stats.drawnHigh}`) }
      expect(grains.size).toBeLessThanOrEqual(3)
    }
    console.info(`world arch far picture: ${sizes.join(', ')}`)
    view.dispose()
  })

  it('marks its open sky for the glow only while it is in view and a glow is drawn: else a low far sun whites the frame out, or the canvas is left with a hole', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const marked = (glowing: boolean): number => { markGlow(glowing); return glowMarked.value }
    const look = (z: number): void => { camera.lookAt(0, 6, z); camera.updateMatrixWorld(); view.update(camera, pose, 0.016) }
    expect(glowMarked.value).toBe(0)
    camera.position.set(0, 3, 30)
    look(0)
    expect(marked(true)).toBe(0) // nowhere to lead yet
    view.setDestination({ recipe: 'desert', seed: 7 })
    look(0)
    expect(marked(true)).toBe(1)
    expect(marked(false)).toBe(0)
    look(60)
    expect(marked(true)).toBe(0) // behind the camera
    look(0)
    expect(marked(true)).toBe(1)
    view.dispose()
    expect(marked(true)).toBe(0)
  })

  it('puts its read in the glow\'s shader as it is made and leaves it there when it goes: else every player pays for an arch they do not have, or taking one away stops the drive for a build', () => {
    const renderer = new WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new NodeFrame() }, getContext: () => null })
    const draw = vi.spyOn(RenderPipeline.prototype, 'render').mockImplementation(() => {}), scene = new Scene(), camera = new PerspectiveCamera(), was = params.get('post.bloom')!.value
    params.set('post.bloom', 0.2)
    const chain = new PostChain({ quality: { postTier: 'lite', getQualityState: () => ({ level: 3 }) } }, { sunDirection: new DirectionalLight().position })
    const reads = (): boolean => { chain.render(renderer, scene, camera); return chain['liveSpec'].glowMarks }
    try {
      expect(reads()).toBe(false)
      const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true })
      // The cover its own materials wait for finds the new glow to build as well.
      expect(chain.needsLiveBuild()).toBe(true)
      expect(reads()).toBe(true)
      const { builds } = chain
      view.dispose()
      expect(reads()).toBe(true)
      expect(chain.builds).toBe(builds)
    } finally {
      chain.dispose()
      draw.mockRestore()
      params.set('post.bloom', was)
    }
  })

  it('paints once on every phone level: a phone never redraws another world each frame', () => {
    for (let level = 0; level <= 5; level++) {
      const cell = presetCell(archFarView.def.id, level as 0, 'mobile')
      expect(farViewTier(Number(cell))).toBe(FAR_VIEW_PAINTED)
    }
    // Desktop levels each name a tier the far view knows.
    for (let level = 0; level <= 5; level++) expect([0, 1, 2]).toContain(Number(presetCell(archFarView.def.id, level as 0, 'desktop')))
  })
})

describe('world arch surface', () => {
  const still = { coming: null, held: false, off: 25, speed: 0, left: 0, calm: false }

  it('is nothing at all at strength 0, whatever passes', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true, curve: false })
    const { uPool, uShimmer, uWin } = view as unknown as Record<'uPool' | 'uShimmer' | 'uWin', { value: { toArray(): number[]; w: number } }>
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    const look = (z: number): void => { camera.position.set(0, 3, z); camera.updateMatrixWorld(); view.update(camera, pose, 1 / 60) }
    view.setDestination({ recipe: 'desert', seed: 7 })
    try {
      // It is there to begin with, and what it leans to see past the opening's edge is in the picture.
      for (let i = 0; i < 120; i++) look(25)
      expect(Math.min(...uPool.value.toArray())).toBeGreaterThan(0)
      const wide = uWin.value.toArray()[0]
      params.set(archShimmer.def.id, 0)
      view.shimmer({ x: 2, y: 1, z: 0 })
      for (let i = 0; i < 30; i++) { look(25 - i * 0.4); expect([...uPool.value.toArray(), uShimmer.value.w]).toEqual([0, 0, 0]) }
      look(25)
      expect(uWin.value.toArray()[0]).toBeGreaterThan(wide)
    } finally { params.set(archShimmer.def.id, archShimmer.def.default); view.dispose() }
  })

  it('is gone before a vehicle is at the plane, without a jump, and comes back slowly after', () => {
    // The plain picture takes the screen at the plane: whatever of the surface is left there vanishes in one frame.
    for (const speed of [2, 8, 16, 30, 60]) for (const dt of [1 / 60, 1 / 20]) {
      const pool = new FarPool()
      let metres = speed * 4, was = Infinity
      for (; metres > 0; metres -= speed * dt) {
        pool.step(dt, 1, { ...still, coming: metres / speed, off: metres + 8, speed })
        if (was < Infinity) expect(was - pool.mirror, `at ${speed} m/s`).toBeLessThan(0.3)
        was = pool.mirror
      }
      expect([pool.mirror, pool.lean], `at ${speed} m/s`).toEqual([0, 0])
      pool.step(dt, 1, { ...still, coming: 0, held: true })
      expect([pool.mirror, pool.lean]).toEqual([0, 0])
      pool.step(1 / 60, 1, still)
      expect(pool.mirror).toBeLessThan(0.1)
      for (let i = 0; i < 240; i++) pool.step(1 / 60, 1, still)
      expect(pool.mirror).toBeGreaterThan(0)
    }
    // A car that turns in at the last moment.
    const late = new FarPool()
    late.step(1 / 60, 1, still)
    expect(late.mirror).toBeGreaterThan(0)
    late.step(1 / 60, 1, { ...still, coming: 0.3 })
    expect([late.mirror, late.lean]).toEqual([0, 0])
  })

  it('lies still for a player who asked for less motion', () => {
    const pool = new FarPool()
    pool.step(1 / 60, 1, { ...still, calm: true })
    const beat = [...pool.beat]
    for (let i = 0; i < 60; i++) pool.step(1 / 60, 1, { ...still, calm: true, speed: 30, left: 1, off: 10 })
    expect(pool.lean).toBe(0)
    expect(pool.beat).toEqual(beat)
  })

  it('gives the opening and the far land shaders both backends take', () => {
    // The top levels draw the frame into two targets, and the second is told how each pixel moved.
    const frame = new RenderTarget(8, 8, { count: 2, type: HalfFloatType }), moving = mrt({ output, velocity })
    frame.textures[0].name = 'output'; frame.textures[1].name = 'velocity'
    for (const tier of [FAR_VIEW_PAINTED, FAR_VIEW_LIVE] as const) {
      const view = new FarView({ renderer: stubRenderer(), tier: () => tier, worker: false, holdGround: true, curve: false })
      const wgsl = buildStages(view.apertureMesh, WGSLNodeBuilder), glsl = buildStages(view.apertureMesh, GLSLNodeBuilder)
      expect([...shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), ...wgslReservedKeywordErrors(wgsl.fragment)]).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      const targets = [vi.spyOn(WebGPURenderer.prototype, 'getMRT').mockReturnValue(moving), vi.spyOn(WebGPURenderer.prototype, 'getRenderTarget').mockReturnValue(frame)]
      try {
        for (const mesh of view.precompileMeshes()) {
          const both = buildStages(mesh, WGSLNodeBuilder), other = buildStages(mesh, GLSLNodeBuilder)
          expect([...shaderScopeErrors(both.vertex, both.fragment, 'wgsl'), ...wgslReservedKeywordErrors(both.fragment), ...shaderScopeErrors(other.vertex, other.fragment, 'glsl')]).toEqual([])
        }
      } finally { for (const target of targets) target.mockRestore() }
      if (tier === FAR_VIEW_LIVE) for (const [name, mesh] of Object.entries(view as unknown as Record<string, Mesh>)) if (['ground', 'fine', 'sheet', 'deck', 'standing'].includes(name)) {
        const land = buildStages(mesh, WGSLNodeBuilder), other = buildStages(mesh, GLSLNodeBuilder)
        expect([...shaderScopeErrors(land.vertex, land.fragment, 'wgsl'), ...wgslReservedKeywordErrors(land.fragment), ...shaderScopeErrors(other.vertex, other.fragment, 'glsl')], name).toEqual([])
      }
      view.dispose()
    }
  })
})

describe('world arch held view', () => {
  it('lets the light of another car\'s leaving run out by itself, and keeps none for later', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }, car = { x: 4, y: 1, z: -1 }
    const light = (): number => (view as unknown as { uShimmer: { value: { w: number } } }).uShimmer.value.w
    const run = (seconds: number) => { for (let t = 0; t < seconds; t += 0.05) view.update(camera, pose, 0.05) }
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    view.setDestination({ recipe: 'desert', seed: 7 })
    view.shimmer(car) // the opening has not been drawn yet
    run(0.1)
    expect(light()).toBe(0)
    view.shimmer(car)
    run(0.3)
    expect(light()).toBeGreaterThan(0)
    run(3)
    expect(light()).toBe(0)
    view.fill = 1
    view.shimmer(car)
    view.fill = 0
    run(0.1)
    expect(light()).toBe(0)
    view.dispose()
  })

  it('hides the sea and the sky behind the opening, and lies under the water in front of it', () => {
    for (const tier of [FAR_VIEW_PAINTED, FAR_VIEW_LIVE] as const) {
      const view = new FarView({ renderer: stubRenderer(), tier: () => tier, worker: false, holdGround: true })
      const opening = view.apertureMesh, paint = opening.material as Material
      const sea = new Mesh(new PlaneGeometry(), new MeshBasicMaterial({ transparent: true, depthWrite: false })), sky = new Mesh(new PlaneGeometry(), new MeshBasicMaterial({ depthWrite: false }))
      sea.renderOrder = WATER_RENDER_ORDER
      sky.renderOrder = 1000 // AlienSkyMesh, the last solid thing of a world
      /** As the renderer sorts: all that is solid, then all that is see-through, each by its order. */
      const turn = (m: Mesh) => ((m.material as Material).transparent ? 1e6 : 0) + m.renderOrder
      for (const other of [sea, sky]) expect(turn(opening)).toBeLessThan(turn(other))
      expect([paint.depthTest, paint.depthWrite]).toEqual([true, true])
      view.dispose()
    }
  })

  it('moves on the screen as the far land does, past it and through it: else that land goes soft in a sharp ring, and smears as a vehicle crosses', () => {
    for (const tier of [FAR_VIEW_PAINTED, FAR_VIEW_LIVE] as const) {
      const view = new FarView({ renderer: stubRenderer(), tier: () => tier, worker: false, holdGround: true, curve: false })
      const { uNow, uWas, roll } = view as unknown as { uNow: { value: Matrix4 }; uWas: { value: Matrix4 }; roll(frame: number): void }
      const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), n = new Vector3(Math.sin(0.7), 0, Math.cos(0.7)), r = new Vector3(n.z, 0, -n.x), up = new Vector3(0, 1, 0), p = new Vector3(3, 6.5, -4)
      // Far places as they would stand if this world went on behind the opening: across, up and beyond, metres. The last is the sky.
      const places = [[-20, 4, 120], [5, -5, 25], [60, 40, 900], [0, 0, 1e7]].map(([a, b, d]) => p.clone().addScaledVector(r, a).addScaledVector(up, b).addScaledVector(n, -d))
      view.setDestination({ recipe: 'desert', seed: 7 })
      let frame = 0
      /** Draw the frame `i` steps on the way past. `turn`: the crossing's, which has carried the camera and the opening with it to elsewhere. */
      const draw = (i: number, turn: Matrix4): void => {
        camera.position.copy(p).addScaledVector(n, 25 - i * 0.1).addScaledVector(r, i * 0.3 - 9).setY(3 + i * 0.01)
        camera.lookAt(p.x, 6, p.z); camera.rotateY(i * 0.01); camera.updateMatrix()
        camera.applyMatrix4(turn); camera.updateMatrixWorld()
        view.update(camera, { p: p.clone().applyMatrix4(turn).toArray(), n: n.clone().transformDirection(turn).toArray(), up: [0, 1, 0] }, 1 / 60)
        roll.call(view, ++frame)
      }
      const on = (by: Matrix4, at: Vector4): [number, number] => { const q = at.clone().applyMatrix4(by); return [q.x / q.w, q.y / q.w] }
      const seen = (turn: Matrix4) => places.map(at => at.clone().applyMatrix4(turn).applyMatrix4(camera.matrixWorldInverse))
      const shown = (turn: Matrix4) => seen(turn).map(q => { const at = q.clone().applyMatrix4(camera.projectionMatrix); return [at.x, at.y] })
      const told = (turn: Matrix4) => seen(turn).map(q => { const off = q.length(), at = new Vector4(q.x / off, q.y / off, q.z / off, 1 / off), now = on(uNow.value, at), was = on(uWas.value, at); return [now[0] - was[0], now[1] - was[1]] })
      const here = new Matrix4(), there = new Matrix4().makeRotationY(2.3).setPosition(700, 40, -350)
      draw(0, here)
      for (let i = 1, turn = here; i < 8; i++) {
        const before = shown(turn)
        if (i === 5) turn = there
        draw(i, turn)
        const after = shown(turn), moved = told(turn)
        places.forEach((_, k) => { for (const axis of [0, 1]) expect(moved[k][axis], `place ${k}, frame ${i}`).toBeCloseTo(after[k][axis] - before[k][axis], 4) })
        expect(Math.hypot(...after[1].map((v, axis) => v - before[1][axis]))).toBeGreaterThan(1e-3)
      }
      // A paused world is drawn again without an update, and stands still.
      roll.call(view, ++frame)
      for (const move of told(there)) expect(Math.hypot(...move)).toBeLessThan(1e-6)
      view.dispose()
    }
  })

  it('opens from nothing at the end of its range, with no jump on the way in, out or turning round', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_PAINTED, worker: false, holdGround: true })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }, range = Number(params.get('arch.farRange')!.value)
    view.setDestination({ recipe: 'desert', seed: 7 })
    /** How much of its full size the opening is drawn at from `off` metres. */
    const size = (off: number): number => {
      camera.position.set(0, 6.5, off); camera.updateMatrixWorld()
      view.update(camera, pose, 0.016)
      return view.apertureMesh.visible ? view.apertureMesh.matrixWorld.getMaxScaleOnAxis() : 0
    }
    const way: number[] = []
    for (let off = range + 5; off > range * 0.8; off -= 0.5) way.push(size(off))
    expect(way[0]).toBe(0)
    expect(way.at(-1)).toBe(1)
    for (let i = 1; i < way.length; i++) { expect(way[i]).toBeGreaterThanOrEqual(way[i - 1]); expect(way[i] - way[i - 1]).toBeLessThan(0.03) }
    const there = size(range * 0.94)
    size(range * 0.9)
    expect(size(range * 0.94)).toBe(there)
    view.dispose()
  })

  it('leaves the vehicle in front of it and the old world behind it, water included', () => {
    const view = new FarView({ renderer: stubRenderer(), tier: () => FAR_VIEW_LIVE, worker: false, holdGround: true })
    const scene = new Scene(), camera = new PerspectiveCamera(60, 1.6, 0.1, 5000), pose: PortalPose = { p: [0, 6.5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    scene.add(view.apertureMesh)
    camera.position.set(0, 3, 9); camera.updateMatrixWorld()
    view.setDestination({ recipe: 'desert', seed: 7 })
    /** What the renderer would draw of the view, in the order it would draw it. */
    const drawn = () => { const out: Mesh[] = []; scene.traverseVisible(o => { if ((o as Mesh).isMesh && o.layers.test(camera.layers)) out.push(o as Mesh) }); return out }
    view.update(camera, pose, 0.016)
    expect(drawn()).toEqual([view.apertureMesh])

    view.fill = 1
    view.update(camera, pose, 0.016)
    const [sheet, wipe] = drawn()
    expect(drawn()).toHaveLength(2)
    // Opaque and transparent things are drawn as two lists. In the wrong one the sheet paints over the vehicle.
    expect((sheet.material as Material).transparent).toBe(false)
    expect((wipe.material as Material).transparent).toBe(true)
    // The sky is the last opaque thing of a world, at 1000 (AlienSkyMesh); water is at -2.
    expect(sheet.renderOrder).toBeGreaterThan(1000)
    expect(wipe.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    expect(unsortedTransparent(scene)).toEqual([])
    for (const mesh of [view.apertureMesh, sheet, wipe]) expect([...view.precompileMeshes()]).toContain(mesh)

    view.release(0.05)
    for (let i = 0; i < 4; i++) view.update(camera, pose, 0.05)
    expect(drawn()).toEqual([view.apertureMesh])
    view.dispose()
  })
})
