/**
 * Regression guards for #954 Tropic shadow-draw and TropicFlora triangle cuts:
 * - TropicFlora PlantShadows uses dedicated silhouette-matched shadow casters instead of full mid meshes
 * - Sunscroll mid/far and Cathedral Fig mid keep lossless triangle budgets with finite unit normals
 * - Tropic shore birds only cast sun shadows from near coats (matching monkSeals and seaFauna)
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { qualityProfile } from '../../src/core/quality'
import { TROPIC_SHORE_BIRDS } from '../../src/world/creatures/tropicBirds'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { PLANT_SHADOW_LAYER } from '../../src/world/terrain/plantShadows'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { grow, growShadow } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { sharedTerrain } from './sharedTerrain'

const savedProfile = qualityProfile.value

afterAll(() => {
  params.set(qualityProfile.def.id, savedProfile)
})

function triCount(g: THREE.BufferGeometry): number {
  return Math.floor((g.index ? g.index.count : g.getAttribute('position').count) / 3)
}

function assertFiniteGeometry(g: THREE.BufferGeometry, label: string): void {
  const pos = g.getAttribute('position')
  const norm = g.getAttribute('normal')
  const uv = g.getAttribute('uv')
  const bot = g.getAttribute('botanics')
  expect(pos.count, `${label} vertex count`).toBeGreaterThan(0)
  expect(uv, `${label} uv`).toBeDefined()
  expect(bot, `${label} botanics`).toBeDefined()
  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i)), `${label} pos[${i}]`).toBe(true)
    const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
    const len = Math.hypot(nx, ny, nz)
    expect(Number.isFinite(len) && len > 0.5 && len < 1.5, `${label} normal[${i}] len=${len}`).toBe(true)
  }
}

describe('TropicFlora lossless geometry and shadow caster budgets (#954)', () => {
  it('keeps finite geometry and tight triangle budgets across canopy LODs and shadow casters', () => {
    const sunMid = grow(0, 1)
    const sunFar = grow(0, 2)
    const sunShadow = growShadow(0)
    const figMid = grow(1, 1)
    const figFar = grow(1, 2)
    const figShadow = growShadow(1)
    try {
      for (const [label, geo] of [
        ['sunscroll mid', sunMid],
        ['sunscroll far', sunFar],
        ['sunscroll shadow', sunShadow],
        ['fig mid', figMid],
        ['fig far', figFar],
        ['fig shadow', figShadow],
      ] as const) {
        assertFiniteGeometry(geo, label)
      }

      // Dedicated shadow casters cut ~80% of TropicFlora shadow triangles vs mid meshes.
      expect(triCount(sunShadow)).toBeLessThanOrEqual(420)
      expect(triCount(sunShadow)).toBeLessThan(triCount(sunMid) * 0.2)
      expect(triCount(figShadow)).toBeLessThanOrEqual(1280)
      expect(triCount(figShadow)).toBeLessThan(triCount(figMid) * 0.45)

      // Lossless main-pass mid/far budgets.
      expect(triCount(sunMid)).toBeLessThanOrEqual(2800)
      expect(triCount(sunFar)).toBeLessThanOrEqual(450)
      expect(triCount(figMid)).toBeLessThanOrEqual(3350)
      expect(triCount(figFar)).toBeLessThanOrEqual(560)

      // Shadow caster bounding silhouettes stay aligned with mid tiers (#1007).
      for (const [label, mid, shadow] of [
        ['sunscroll', sunMid, sunShadow],
        ['fig', figMid, figShadow],
      ] as const) {
        mid.computeBoundingBox()
        shadow.computeBoundingBox()
        const mb = mid.boundingBox!, sb = shadow.boundingBox!
        expect(Math.abs(sb.min.x - mb.min.x), `${label} min.x`).toBeLessThan(0.5)
        expect(Math.abs(sb.max.x - mb.max.x), `${label} max.x`).toBeLessThan(0.5)
        expect(Math.abs(sb.min.z - mb.min.z), `${label} min.z`).toBeLessThan(0.5)
        expect(Math.abs(sb.max.z - mb.max.z), `${label} max.z`).toBeLessThan(0.5)
        expect(Math.abs(sb.min.y - mb.min.y), `${label} min.y`).toBeLessThan(0.5)
      }
    } finally {
      for (const g of [sunMid, sunFar, sunShadow, figMid, figFar, figShadow]) g.dispose()
    }
  })

  it('mounts dedicated shadow casters onto PLANT_SHADOW_LAYER in TropicFlora', () => {
    params.set(qualityProfile.def.id, 2)
    applyPlanet('archipelago', canonicalSeed('archipelago'), { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(canonicalSeed('archipelago'), currentTerrainSettings())
    const flora = new TropicFlora(new THREE.Scene(), new HeightSampler(data), new THREE.PerspectiveCamera())
    try {
      const shadowMeshes: THREE.InstancedMesh[] = []
      flora.group.traverse((o) => {
        if (o instanceof THREE.InstancedMesh && o.layers.mask === 1 << PLANT_SHADOW_LAYER) {
          shadowMeshes.push(o)
        }
      })
      expect(shadowMeshes.map((m) => m.name).sort()).toEqual([
        'Cathedral Fig shadow',
        'Sunscroll Tree Fern shadow',
      ])
      const byName = new Map(shadowMeshes.map((m) => [m.name, m]))
      expect(triCount(byName.get('Sunscroll Tree Fern shadow')!.geometry)).toBeLessThanOrEqual(420)
      expect(triCount(byName.get('Cathedral Fig shadow')!.geometry)).toBeLessThanOrEqual(1280)
      for (const m of shadowMeshes) {
        expect(m.geometry.getAttribute('lodFade'), `${m.name} lodFade`).toBeDefined()
        expect(m.geometry.getAttribute('botanics'), `${m.name} botanics`).toBeDefined()
      }
    } finally {
      flora.dispose()
    }
  })
})

describe('Tropic shore birds shadow-casting filter (#954)', () => {
  it('casts sun shadows only from near coats on desktop and disables all on mobile', () => {
    const seed = canonicalSeed('archipelago')
    applyPlanet('archipelago', seed, { nameSeed: 1, fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)

    for (const [profile, expectNearCast] of [[2, true], [1, false]] as const) {
      params.set(qualityProfile.def.id, profile)
      const scene = new THREE.Scene()
      const game = { camera: new THREE.PerspectiveCamera(70, 1), scene, isPaused: false, worldInView: false }
      const birds = TROPIC_SHORE_BIRDS.create({ data, sampler, game } as unknown as WorldFaunaContext)
      try {
        const group = scene.children.find((c) => c.name === 'Tropic shore birds')
        expect(group).toBeDefined()
        let nearCoats = 0
        let suppressed = 0
        for (const child of group!.children) {
          if (!(child instanceof THREE.SkinnedMesh) || child.name === 'Wildlife warm-up') continue
          if (child.name.endsWith(', near coat')) {
            nearCoats++
            expect(child.castShadow, `profile=${profile} ${child.name}`).toBe(expectNearCast)
          } else {
            suppressed++
            expect(child.castShadow, `profile=${profile} ${child.name}`).toBe(false)
          }
        }
        expect(nearCoats).toBeGreaterThan(0)
        expect(suppressed).toBeGreaterThan(0)
      } finally {
        birds.dispose()
      }
    }
  })
})
