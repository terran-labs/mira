import { Scene } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { ALPINE_VALLEY_SEED, alpineAscentBranchRoute } from '../../src/world/terrain/alpineValley'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'

it('keeps the Alpine valley lake open and supports the dry road around the frozen shore after terrain transfer', async () => {
  const recipe = PLANETS.find(planet => planet.id === 'alpine')!
  const settings = { ...settingsForRecipe(recipe), alpineAscent: 1, alpineRelief: 1, treeCover: 0.7 }
  type Request = { key: string; seed: number; settings: typeof settings }
  type Reply = { data?: TerrainData; error?: string }
  const inbox: { reply?: Reply } = {}
  // Run the production worker handler and send its reply through the same structured
  // clone and transfer list, without starting a separate worker in Vitest.
  const scope = {
    onmessage: null as ((event: { data: Request }) => void) | null,
    postMessage(reply: Reply, transfer?: Transferable[]) {
      inbox.reply = structuredClone(reply, { transfer })
    },
  }
  vi.stubGlobal('self', scope)
  try {
    await import('../../src/world/terrain/terrainWorker')
    scope.onmessage?.({ data: { key: 'alpine-ascent', seed: ALPINE_VALLEY_SEED, settings } })
  } finally {
    vi.unstubAllGlobals()
  }
  const data = inbox.reply?.data
  if (!data) throw new Error(inbox.reply?.error ?? 'The terrain worker produced no reply')
  const ascent = data.alpineAscent
  const lake = ascent?.lake
  const frozen = ascent?.frozenShore
  if (!ascent || !lake || !frozen) throw new Error('The terrain worker reply needs both the valley lake and the frozen shore')
  const roadPoints = ascent.route.slice(1)
  const distanceToLake = (point: { x: number; z: number }) => Math.hypot(point.x - lake.x, point.z - lake.z)
  const road = roadPoints.reduce((nearest, point) => distanceToLake(point) < distanceToLake(nearest) ? point : nearest)
  const branch = alpineAscentBranchRoute(data, 'shoulder')
  expect(branch.length).toBeGreaterThan(1)

  await initPhysics()
  const world = createWorld(9.81)
  const savedSea = worldLavaAltitude.value
  const savedKind = worldSeaKind.value
  let volcanics: Volcanics | undefined
  try {
    params.set(worldLavaAltitude.def.id, Number(recipe.values[worldLavaAltitude.def.id]))
    params.set(worldSeaKind.def.id, Number(recipe.values[worldSeaKind.def.id]))
    snapSeaLevel()
    const sampler = new HeightSampler(data)
    const ground = createTerrainCollider(world, data)
    const ice = new Volcanics(new Scene(), sampler, undefined, undefined, undefined, undefined, world)
    volcanics = ice
    world.step()
    // The real queries populate their caches on first use. heightAt reads the
    // sampler, inland ice from Volcanics, and the separate frozen-sea height.
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, sampler, volcanics: ice, version: 1, iceTop: -Infinity,
      bodies: {
        sea: { kind: 'sea', liquid: 'water', frozen: false },
        inland: { kind: 'inland', liquid: 'water', frozen: false },
      },
    }) as ProceduralTerrain

    expect(terrain.liquidBodyAt(lake.x, lake.z)).toEqual({ kind: 'inland', liquid: 'water', frozen: false })
    expect(terrain.liquidLevelAt(lake.x, lake.z)).toBe(lake.surface)
    expect(terrain.liquidHeightAt(lake.x, lake.z)).toBeGreaterThan(sampler.heightAt(lake.x, lake.z))
    expect(terrain.liquidBodyAt(road.x, road.z)).toBeNull()
    expect(terrain.liquidHeightAt(road.x, road.z)).toBeLessThanOrEqual(sampler.heightAt(road.x, road.z))

    const iceHeight = ice.inlandIceHeightAt(frozen.x, frozen.z)
    expect(iceHeight).toBeGreaterThan(sampler.heightAt(frozen.x, frozen.z))
    expect(terrain.heightAt(frozen.x, frozen.z)).toBeCloseTo(iceHeight, 5)
    expect(terrain.liquidBodyAt(frozen.x, frozen.z)).toBeNull()
    expect(terrain.liquidHeightAt(frozen.x, frozen.z)).toBe(-Infinity)

    const down = { x: 0, y: -1, z: 0 }
    const iceHit = world.castRay(new RAPIER.Ray({ x: frozen.x, y: iceHeight + data.cell, z: frozen.z }, down), data.cell * 2, true)
    if (!iceHit) throw new Error('The frozen shore lake has no collider under its ice surface')
    expect(iceHit.collider.handle).not.toBe(ground.handle)
    expect(iceHit.timeOfImpact).toBeCloseTo(data.cell, 2)

    // Require a stretch beside the ice within the road's built shoulder
    // envelope. Check the centre and both edges between survey points, too.
    let firstAlongShore: { x: number; z: number } | undefined
    let shoreSpan = 0
    for (let i = 1; i < branch.length; i++) {
      const a = branch[i - 1], b = branch[i]
      const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz)
      if (length === 0) continue
      const steps = Math.ceil(length / (data.cell * 0.5))
      for (let j = 0; j <= steps; j++) {
        const x = a.x + dx * j / steps, z = a.z + dz * j / steps
        const distance = Math.hypot(x - frozen.x, z - frozen.z)
        if (distance <= frozen.radius + ROAD_FLAT_HALF + ROAD_SHOULDER) {
          firstAlongShore ??= { x, z }
          shoreSpan = Math.max(shoreSpan, Math.hypot(x - firstAlongShore.x, z - firstAlongShore.z))
        } else {
          firstAlongShore = undefined
        }
        for (const offset of [-ROAD_WIDTH / 2, 0, ROAD_WIDTH / 2]) {
          const px = x - dz * offset / length, pz = z + dx * offset / length
          const height = sampler.heightAt(px, pz)
          expect(terrain.liquidBodyAt(px, pz)).toBeNull()
          expect(terrain.heightAt(px, pz)).toBeCloseTo(height, 5)
          const ray = new RAPIER.Ray({ x: px, y: height + data.cell, z: pz }, down)
          const hit = world.castRay(ray, data.cell * 2, true)
          if (!hit) throw new Error(`The shoreline road has no support at (${px}, ${pz})`)
          expect(hit.collider.handle).toBe(ground.handle)
          // Rapier's float32 height field agrees with the sampler to a centimetre.
          expect(Math.abs(hit.timeOfImpact - data.cell)).toBeLessThan(0.01)
        }
      }
    }
    expect(shoreSpan).toBeGreaterThanOrEqual(ROAD_WIDTH)
    expect(terrain.liquidKindAt(lake.x, lake.z)).toBe('water')
  } finally {
    volcanics?.dispose()
    world.free()
    params.set(worldLavaAltitude.def.id, savedSea)
    params.set(worldSeaKind.def.id, savedKind)
    snapSeaLevel()
  }
})
