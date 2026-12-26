import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import { faunaCelebration } from '../../shared/faunaParams'
import { initPhysics, RAPIER } from '../../src/core/physics'
import {
  applySpaceBaseHolidayPalette,
  buildMergedSolidBuffer,
  buildSpaceBaseGeometry,
  createSpaceBaseHolidayUniforms,
  generateBaseArchetype,
  liftHolidayLampColor,
  OPAQUE_ARCH_ROLES,
  SpaceBaseSystem,
} from '../../src/world/architecture'
import { basesNightLights, nightLevel } from '../../src/world/architecture/baseNight'
import {
  CELEBRATION_CYCLES,
  celebrationById,
  setCelebrationOverride,
} from '../../src/world/creatures/celebrations'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)

const localNightDate = (y: number, m: number, d: number) => new Date(y, m - 1, d, 22, 30, 0)

afterEach(() => {
  setCelebrationOverride('auto')
  params.set(basesNightLights.def.id, basesNightLights.def.default)
})

describe('Space base holiday lamps (#1282, #1088, #1264)', () => {
  it('lifts every holiday palette cleanly into readable, finite, non-black lamp colours', () => {
    expect(CELEBRATION_CYCLES).toHaveLength(14)
    expect('betaDefault' in faunaCelebration.def).toBe(false)
    expect(defaultForChannel(faunaCelebration.def, 'beta')).toBe(0)
    expect(defaultForChannel(faunaCelebration.def, 'production')).toBe(0)

    const uniforms = createSpaceBaseHolidayUniforms()
    for (const cycle of CELEBRATION_CYCLES) {
      const lifted = [
        liftHolidayLampColor(cycle.palette.primary, cycle.palette.glow),
        liftHolidayLampColor(cycle.palette.secondary, cycle.palette.glow),
        liftHolidayLampColor(cycle.palette.accent, cycle.palette.glow),
        liftHolidayLampColor(cycle.palette.glow, cycle.palette.glow),
      ]
      for (const c of lifted) {
        expect(Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b), `${cycle.id} finite`).toBe(true)
        expect(c.r).toBeGreaterThanOrEqual(0)
        expect(c.g).toBeGreaterThanOrEqual(0)
        expect(c.b).toBeGreaterThanOrEqual(0)
        expect(c.r).toBeLessThanOrEqual(0.95)
        expect(c.g).toBeLessThanOrEqual(0.95)
        expect(c.b).toBeLessThanOrEqual(0.95)
        const peak = Math.max(c.r, c.g, c.b)
        expect(peak, `${cycle.id} lamp clearly lit`).toBeGreaterThanOrEqual(0.65)
        const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
        expect(lum, `${cycle.id} lamp readable on night sky`).toBeGreaterThanOrEqual(0.14)
      }

      // Every holiday's 3-lamp palette carries distinct hues (including dual-blue + gold Hanukkah).
      const d01 = Math.hypot(lifted[0].r - lifted[1].r, lifted[0].g - lifted[1].g, lifted[0].b - lifted[1].b)
      const d02 = Math.hypot(lifted[0].r - lifted[2].r, lifted[0].g - lifted[2].g, lifted[0].b - lifted[2].b)
      const d12 = Math.hypot(lifted[1].r - lifted[2].r, lifted[1].g - lifted[2].g, lifted[1].b - lifted[2].b)
      expect(d01, `${cycle.id} distinct primary vs secondary`).toBeGreaterThan(0.08)
      expect(Math.max(d01, d02, d12), `${cycle.id} strong palette contrast`).toBeGreaterThan(0.45)

      applySpaceBaseHolidayPalette(uniforms, cycle, 1)
      expect(uniforms.activeId).toBe(cycle.id)
      expect(uniforms.strength.value).toBeCloseTo(cycle.intensity, 5)
    }

    // Quiet day or daytime zeroes strength immediately.
    applySpaceBaseHolidayPalette(uniforms, celebrationById('diwali')!, 0)
    expect(uniforms.strength.value).toBe(0)
    applySpaceBaseHolidayPalette(uniforms, null, 1)
    expect(uniforms.strength.value).toBe(0)
    expect(uniforms.activeId).toBeNull()
  })

  it('activates only on active holiday calendar nights, stays off on quiet nights, daylight, celebration=off, and nightLights=0', () => {
    applyPlanet('ice', 1)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const sampler = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
    const system = new SpaceBaseSystem(scene, world, sampler, camera)

    try {
      // 1. Quiet calendar night (July 15, 2026) -> completely ordinary (strength === 0).
      setCelebrationOverride('auto')
      system.setDaylight(0)
      system.syncCelebration(localNightDate(2026, 7, 15))
      expect(system.holidayLampState().activeId).toBeNull()
      expect(system.holidayLampState().strength).toBe(0)

      // 2. Active holiday night (Dec 25, 2026 Winter Solstice) -> active at full night strength.
      system.syncCelebration(localNightDate(2026, 12, 25))
      expect(system.holidayLampState().activeId).toBe('winter-solstice')
      expect(system.holidayLampState().strength).toBeCloseTo(1, 4)

      // 3. Dusk (daylight = 0.35) -> smooth partial ramp matching nightLevel.
      system.setDaylight(0.35)
      system.syncCelebration(localNightDate(2026, 12, 25))
      expect(system.holidayLampState().strength).toBeCloseTo(nightLevel(0.35), 4)
      expect(system.holidayLampState().strength).toBeGreaterThan(0.1)
      expect(system.holidayLampState().strength).toBeLessThan(0.9)

      // 4. Full daylight (daylight = 1) on Dec 25 -> completely ordinary (strength === 0).
      system.setDaylight(1)
      system.syncCelebration(localNightDate(2026, 12, 25))
      expect(system.holidayLampState().strength).toBe(0)

      // 5. celebration=off suppresses holiday lamps even on Dec 25 at midnight.
      system.setDaylight(0)
      setCelebrationOverride('off')
      system.syncCelebration(localNightDate(2026, 12, 25))
      expect(system.holidayLampState().activeId).toBeNull()
      expect(system.holidayLampState().strength).toBe(0)

      // 6. Explicit holiday preview works on a quiet date and swaps palettes cleanly.
      setCelebrationOverride('diwali')
      system.update(0.016)
      expect(system.holidayLampState().activeId).toBe('diwali')
      expect(system.holidayLampState().strength).toBeCloseTo(1, 4)
      const diwaliPrimary = system.holidayLampState().primary.clone()

      setCelebrationOverride('hanukkah')
      system.update(0.016)
      expect(system.holidayLampState().activeId).toBe('hanukkah')
      expect(system.holidayLampState().strength).toBeCloseTo(1, 4)
      expect(system.holidayLampState().primary.equals(diwaliPrimary)).toBe(false)

      // 7. bases.nightLights = 0 (e.g. minimal quality tier) turns holiday lamps cleanly off.
      params.set(basesNightLights.def.id, 0)
      system.update(0.016)
      expect(system.holidayLampState().strength).toBe(0)
    } finally {
      system.dispose()
      world.free()
    }
  })

  it('adds zero extra draws, lights, samplers, materials, triangles, or colliders when holidays toggle', () => {
    for (const planet of ['ice', 'alpine'] as const) {
      applyPlanet(planet, 1)
      const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera()
      const sampler = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
      const system = new SpaceBaseSystem(scene, world, sampler, camera)

      try {
        setCelebrationOverride('off')
        system.setDaylight(0)
        system.update(0.016)

        const baseDraws = system.drawCallCount()
        const baseTris = system.triangleCount()
        const baseColliders = world.colliders.len()
        const baseMaterials = [...system.precompileMeshes()].map(m => m.material)
        expect(baseDraws).toBeGreaterThan(0)

        // Toggle through multiple active holidays live at runtime.
        for (const id of ['winter-solstice', 'lunar-new-year', 'diwali', 'hanukkah', 'off'] as const) {
          setCelebrationOverride(id)
          system.update(0.016)

          expect(system.drawCallCount(), `${planet} ${id} draw parity`).toBe(baseDraws)
          expect(system.triangleCount(), `${planet} ${id} triangle parity`).toBe(baseTris)
          expect(world.colliders.len(), `${planet} ${id} collider parity`).toBe(baseColliders)

          const mats = [...system.precompileMeshes()].map(m => m.material)
          expect(mats, `${planet} ${id} identical shared materials`).toEqual(baseMaterials)

          // Zero dynamic lights and zero bitmap texture samplers anywhere in SpaceBaseSystem.
          let lights = 0
          scene.getObjectByName('space-bases')!.traverse(obj => {
            if ((obj as THREE.Light).isLight) lights++
          })
          expect(lights, `${planet} ${id} zero extra lights`).toBe(0)

          for (const mat of mats) {
            const std = mat as THREE.MeshStandardNodeMaterial
            expect(std.map ?? null, `${planet} ${id} map null`).toBeNull()
            expect(std.emissiveMap ?? null, `${planet} ${id} emissiveMap null`).toBeNull()
            expect(std.normalMap ?? null, `${planet} ${id} normalMap null`).toBeNull()
            expect(std.bumpMap ?? null, `${planet} ${id} bumpMap null`).toBeNull()
            expect(std.roughnessMap ?? null, `${planet} ${id} roughnessMap null`).toBeNull()
            expect(std.metalnessMap ?? null, `${planet} ${id} metalnessMap null`).toBeNull()
          }
        }
      } finally {
        system.dispose()
        world.free()
      }
    }
  })

  it('isolates architectural glow lamps cleanly from biosphere blossoms and structural surfaces in merged buffers', () => {
    const built = buildSpaceBaseGeometry(generateBaseArchetype('spiral-skydeck', 42), 1, false)
    const merged = buildMergedSolidBuffer(built)
    try {
      const surf = merged.getAttribute('aSurface')
      let cursor = 0
      let glowVerts = 0
      let blossomVerts = 0
      for (const role of OPAQUE_ARCH_ROLES) {
        const count = built.meshes[role].positions.length / 3
        for (let i = 0; i < count; i++) {
          const z = surf.getZ(cursor + i)
          const w = surf.getW(cursor + i)
          // Mirrors archLampMask(surfAttr): z > 0.9 && w < 0.14 selects strictly `glow`.
          const isArchLamp = z > 0.9 && w < 0.14
          if (role === 'glow') {
            expect(isArchLamp).toBe(true)
            glowVerts++
          } else {
            expect(isArchLamp, `role ${role} must not match architectural lamp mask`).toBe(false)
            if (role === 'blossom') blossomVerts++
          }
        }
        cursor += count
      }
      expect(glowVerts).toBeGreaterThan(100)
      expect(blossomVerts).toBeGreaterThan(0)
    } finally {
      merged.dispose()
    }
  })
})
