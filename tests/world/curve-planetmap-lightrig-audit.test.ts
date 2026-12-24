import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import {
  curveOffsetAt,
  curveRadius,
  limbDrop,
  rigidCurveMatrix,
  setLimbEase,
  updateCurve,
} from '../../src/world/curve'
import { caveToHeadlights, daylightToHeadlights } from '../../src/world/headlightDaylight'
import { applyBounce } from '../../src/world/lightRig'
import { lobbyLook } from '../../src/world/lobbyLook'
import {
  cascadeFar,
  cascadeNormalBias,
  casterHeight,
  fadeEnd,
  fadeStart,
  sunShadowFade,
} from '../../src/world/lowSunShadow'
import { planetCard, planetDaySeconds, planetGravity } from '../../src/world/planetFacts'
import { MAP_RESOLUTION, paintPlanetMap, settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS, applyPlanet, currentPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { generatedWorldName, seedName, worldName } from '../../src/world/worldName'

describe('planetMap tree overlay stride & world/curve/lightRig invariants', () => {
  it('paints lobby planetMap tree canopy overlays strictly at true TREE_STRIDE=5 tree coordinates', () => {
    const W = 256
    const H = 128
    const recipe = PLANETS.find((p) => p.id === 'alpine')!
    const settings = { ...settingsForRecipe(recipe), treeCover: 1 }
    const terrain = generateTerrain(4, settings, { resolution: MAP_RESOLUTION })
    const withTrees = paintPlanetMap('alpine', 4, W, H, { 'terrain.treeCover': 1 })
    const noTrees = paintPlanetMap('alpine', 4, W, H, { 'terrain.treeCover': 0 })

    // Build a lookup of true tree positions using TREE_STRIDE = 5 (x, y, z, scale, species).
    const size = terrain.size
    const half = size / 2
    const perRadian = size / Math.PI
    const ovCell = size / 256
    const wrap = (v: number) => {
      let w = ((v + half) % size + size) % size - half
      if (w === -half) w = half
      return w
    }
    const trueTrees: Array<[number, number]> = []
    for (let i = 0; i + TREE_STRIDE - 1 < terrain.trees.length; i += TREE_STRIDE) {
      trueTrees.push([terrain.trees[i], terrain.trees[i + 2]])
    }
    expect(trueTrees.length).toBeGreaterThan(50)

    let changedPixels = 0
    let unmatchedPixels = 0
    // Equatorial band away from the polar cap blend (|ny| < 0.78).
    for (let py = Math.round(H * 0.2); py < Math.round(H * 0.8); py++) {
      const lat = Math.PI / 2 - ((py + 0.5) / H) * Math.PI
      const wz = wrap(-lat * perRadian)
      for (let px = 0; px < W; px++) {
        const o = (py * W + px) * 4
        const diff =
          Math.abs(withTrees.data[o] - noTrees.data[o]) +
          Math.abs(withTrees.data[o + 1] - noTrees.data[o + 1]) +
          Math.abs(withTrees.data[o + 2] - noTrees.data[o + 2])
        if (diff <= 6) continue
        changedPixels++
        const lon = ((px + 0.5) / W) * Math.PI * 2 - Math.PI
        const wx = wrap(lon * perRadian)
        // Nearest true tree on the wrapping tile must be within ~2.2 overlay cells (bilinear footprint).
        let minD2 = Infinity
        for (let k = 0; k < trueTrees.length; k++) {
          let dx = Math.abs(wx - trueTrees[k][0])
          if (dx > half) dx = size - dx
          let dz = Math.abs(wz - trueTrees[k][1])
          if (dz > half) dz = size - dz
          const d2 = dx * dx + dz * dz
          if (d2 < minD2) minD2 = d2
        }
        if (Math.sqrt(minD2) > ovCell * 2.5) unmatchedPixels++
      }
    }

    expect(changedPixels).toBeGreaterThan(20)
    expect(unmatchedPixels).toBe(0)
  })

  it('guards curve.ts math against zero, negative, and non-finite inputs', () => {
    expect(curveRadius(0, 0.75)).toBe(Infinity)
    expect(curveRadius(-2048, 0.75)).toBe(Infinity)
    expect(curveRadius(NaN, 0.75)).toBe(Infinity)
    expect(curveRadius(2048, 0)).toBe(Infinity)
    expect(curveRadius(2048, -0.5)).toBe(Infinity)
    expect(curveRadius(2048, NaN)).toBe(Infinity)

    // updateCurve with size <= 0 must fall back to flat (invR = 0), never Infinity/NaN.
    updateCurve(new THREE.Vector3(0, 10, 0), 0)
    const out = { x: 1, y: 2, z: 3 }
    curveOffsetAt(new THREE.Vector3(0, 0, NaN), 100, 10, 0, out)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })
    curveOffsetAt(new THREE.Vector3(0, 0, -0.01), 100, 10, 0, out)
    expect(out).toEqual({ x: 0, y: 0, z: 0 })

    // setLimbEase rejects non-finite gain/from/to without poisoning limbDrop.
    setLimbEase(NaN, NaN, Infinity)
    expect(limbDrop(new THREE.Vector3(0, 0, 1 / curveRadius(2048, 0.75)), 400, 100, 0)).toBe(0)
    setLimbEase(0, 0, 1)

    // rigidCurveMatrix with non-finite invR returns identity with finite entries.
    const m = new THREE.Matrix4()
    rigidCurveMatrix(new THREE.Vector3(0, 0, NaN), new THREE.Vector3(50, 10, 50), m)
    expect(m.elements.every(Number.isFinite)).toBe(true)
  })

  it('keeps headlightDaylight, lowSunShadow, lightRig, and seaLevel finite across extreme & 24h solar sweeps', () => {
    const sunCol = new THREE.Color(1, 0.9, 0.8)
    const ambCol = new THREE.Color(0.2, 0.25, 0.35)
    const ground = new THREE.Color()
    const skyGround = new THREE.Color(0.1, 0.12, 0.18)

    // Non-finite input guards.
    expect(Number.isFinite(daylightToHeadlights(NaN, sunCol, ambCol, 1, 0))).toBe(true)
    expect(Number.isFinite(daylightToHeadlights(0.2, sunCol, ambCol, NaN, NaN))).toBe(true)
    expect(Number.isFinite(caveToHeadlights(NaN))).toBe(true)
    expect(Number.isFinite(casterHeight(NaN, 100, 10))).toBe(true)
    expect(Number.isFinite(sunShadowFade(NaN))).toBe(true)
    const savedStart = fadeStart.value
    const savedEnd = fadeEnd.value
    try {
      ;(fadeStart as { value: number }).value = 10
      ;(fadeEnd as { value: number }).value = 10
      expect(sunShadowFade(0.1)).toBe(0)
      expect(sunShadowFade(0.3)).toBe(1)
    } finally {
      ;(fadeStart as { value: number }).value = savedStart
      ;(fadeEnd as { value: number }).value = savedEnd
    }
    expect(Number.isFinite(cascadeFar(300, 80, 20, NaN))).toBe(true)
    expect(Number.isFinite(cascadeNormalBias(0.25, NaN))).toBe(true)
    applyBounce(ground, skyGround, sunCol, Infinity)
    expect(Number.isFinite(ground.r + ground.g + ground.b)).toBe(true)

    // Full 24-hour solar elevation sweep (-90 to +90 deg every 0.5 deg).
    for (let deg = -90; deg <= 90; deg += 0.5) {
      const sunY = Math.sin((deg * Math.PI) / 180)
      applyBounce(ground, skyGround, sunCol, sunY)
      expect(Number.isFinite(ground.r + ground.g + ground.b)).toBe(true)

      const fade = sunShadowFade(sunY)
      expect(fade).toBeGreaterThanOrEqual(0)
      expect(fade).toBeLessThanOrEqual(1)

      const hl0 = daylightToHeadlights(sunY, sunCol, ambCol, 1, 0)
      const hl1 = daylightToHeadlights(sunY, sunCol, ambCol, 1, 1)
      expect(hl0).toBeGreaterThanOrEqual(0)
      expect(hl0).toBeLessThanOrEqual(1)
      expect(hl1).toBeGreaterThanOrEqual(0)
      expect(hl1).toBeLessThanOrEqual(1)

      const ch = casterHeight(sunY * 100, 100, 10)
      const cf = cascadeFar(300, 80, 20, 1 - fade)
      const nb = cascadeNormalBias(0.25, 1 - fade)
      expect(Number.isFinite(ch + cf + nb)).toBe(true)
    }

    // seaLevel ignores non-finite retarget updates.
    const savedAlt = worldLavaAltitude.value
    try {
      worldLavaAltitude.value = 0
      snapSeaLevel()
      expect(seaLevel()).toBe(0)
      // Simulate non-finite subscriber push via params.set guard or direct value.
      ;(worldLavaAltitude as { value: number }).value = NaN
      expect(Number.isFinite(seaLevel())).toBe(true)
    } finally {
      worldLavaAltitude.value = savedAlt
      snapSeaLevel()
    }
  })

  it('passes 10-biome x 100-seed (1,000-world) naming, recipes, facts, lobbyLook, and #680 channel parity invariants', () => {
    let checked = 0
    for (const recipe of PLANETS) {
      const card = planetCard(recipe)
      expect(card).toBeDefined()
      expect(card!.facts).toHaveLength(6)
      expect(planetGravity(recipe)).toBeGreaterThan(0)
      expect(planetDaySeconds(recipe)).toBeGreaterThanOrEqual(0)

      const look = lobbyLook(recipe.id)
      expect(
        [...look.air, ...look.cloudTint, look.airDepth, look.cloud, look.gloss, look.landShare].every(
          Number.isFinite,
        ),
      ).toBe(true)

      const s = settingsForRecipe(recipe)
      expect(Object.values(s).every((v) => typeof v === 'number' && Number.isFinite(v))).toBe(true)

      for (let i = 1; i <= 100; i++) {
        checked++
        const seed = i * 971
        applyPlanet(recipe.id, seed, { source: 'preset' })
        expect(currentPlanet().id).toBe(recipe.id)
        for (const nm of [worldName(seed, seed), worldName(0, seed), generatedWorldName(seed), seedName(seed)]) {
          expect(nm.length).toBeGreaterThan(0)
          expect(nm).not.toMatch(/undefined|NaN/i)
        }
      }
    }
    expect(checked).toBe(PLANETS.length * 100)

    // #680 channel parity: no parameter carries betaDefault.
    for (const p of params.all()) {
      expect('betaDefault' in p.def).toBe(false)
    }
  })
})
