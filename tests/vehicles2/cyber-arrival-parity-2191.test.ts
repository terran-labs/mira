import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { vehicleShading } from '../../src/core/quality'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { cyberSource } from '../../src/vehicles/cyber/cyberAsset'
import { CYBER_CONFIG, type CyberConfigId } from '../../src/vehicles/cyber/params'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import { createLiquidState } from '../../src/vehicles/lava'
import { parseMeshoptGlb } from '../../src/vehicles/skins/meshoptGlb'
import { applySharedPlainShowroom } from '../../src/vehicles/skins/sharedPlain'
import { loadTrackPod } from '../../src/vehicles/trackPod'

/** Match Three.js RenderObject.getGeometryCacheKey() attribute layout signature. */
function geometryAttrKey(geometry: T.BufferGeometry): string {
  return Object.keys(geometry.attributes)
    .sort()
    .map(name => `${name}:${geometry.attributes[name].itemSize}`)
    .join(',')
}

interface MountedCyber {
  readonly config: CyberConfigId
  readonly skin: CyberSkin
  readonly detach: () => void
  dispose(): void
}

async function mountCyber(config: CyberConfigId, standardSource: T.Group, trackPod: T.Group): Promise<MountedCyber> {
  const spec = cyberBuildFor(config)
  const skin = new CyberSkin(spec.wheels, spec.shape, config)
  const owner = new T.Group()
  owner.userData.vehicleHeat = createLiquidState()
  owner.add(skin.object)
  if (config === CYBER_CONFIG.standard) {
    skin.attachGlbAssets(standardSource, standardSource)
  } else {
    const [base, delta, wheels] = await loadCyberShape(config)
    skin.attachGlbAssets(base, wheels ?? trackPod, delta)
  }
  const detach = applySharedPlainShowroom(skin.object)
  return {
    config,
    skin,
    detach,
    dispose() {
      detach()
      skin.dispose()
    },
  }
}

interface DrawTuple {
  readonly name: string
  readonly material: T.Material
  readonly attrs: string
  readonly instanced: boolean
  readonly castShadow: boolean
  readonly receiveShadow: boolean
}

function collectDraws(root: T.Object3D, skipHiddenSolar = true): DrawTuple[] {
  const draws: DrawTuple[] = []
  root.traverse(o => {
    if (!(o instanceof T.Mesh) || Array.isArray(o.material)) return
    if (skipHiddenSolar && o.name === 'cyber-solar-fold' && !o.visible) return
    draws.push({
      name: o.name,
      material: o.material,
      attrs: geometryAttrKey(o.geometry),
      instanced: (o as Partial<T.InstancedMesh>).isInstancedMesh === true,
      castShadow: o.castShadow,
      receiveShadow: o.receiveShadow,
    })
  })
  return draws
}

function findDraw(draws: readonly DrawTuple[], match: (d: DrawTuple) => boolean, label: string): DrawTuple {
  const found = draws.find(match)
  expect(found, label).toBeDefined()
  return found!
}

afterEach(() => {
  params.set(vehicleShading.def.id, vehicleShading.def.default)
})

describe('Cyber variant arrival pipeline parity (#2191)', () => {
  it.each([1, 2])('reuses Standard Cyber pooled materials and vertex layouts at vehicleShading tier %i', async tier => {
    params.set(vehicleShading.def.id, tier)
    const file = resolve(import.meta.dirname, '../../src/vehicles/cyber/meshes/cyber-base.glb')
    const { scene } = await parseMeshoptGlb(readFileSync(file))
    const standardSource = await cyberSource(scene)
    const trackPod = await loadTrackPod()

    const mounted: MountedCyber[] = []
    try {
      const standard = await mountCyber(CYBER_CONFIG.standard, standardSource, trackPod)
      mounted.push(standard)
      const stdDraws = collectDraws(standard.skin.object)
      const stdGlass = findDraw(stdDraws, d => d.material.name.startsWith('cyber-glass'), 'standard glass')
      const stdCaliper = findDraw(stdDraws, d => d.name === 'Wheel_Caliper', 'standard caliper')
      const stdDriverSeat = findDraw(stdDraws, d => d.material.name.startsWith('cyber-driver-seat'), 'standard driver seat')
      const stdTonneau = findDraw(stdDraws, d => d.material.name.startsWith('cyber-tonneau'), 'standard tonneau')

      expect(stdGlass.material.side).toBe(T.FrontSide)
      expect((stdGlass.material as T.MeshStandardMaterial).vertexColors).toBe(true)
      expect(stdCaliper.material.name).toContain('cyber-accent')
      expect((stdCaliper.material as T.MeshStandardMaterial).vertexColors).toBe(true)

      const hasMatchingStandardDraw = (candidate: DrawTuple) =>
        stdDraws.some(
          s =>
            s.material === candidate.material &&
            s.attrs === candidate.attrs &&
            s.instanced === candidate.instanced &&
            s.castShadow === candidate.castShadow &&
            s.receiveShadow === candidate.receiveShadow,
        )

      for (const config of [CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan] as const) {
        const variant = await mountCyber(config, standardSource, trackPod)
        mounted.push(variant)
        const draws = collectDraws(variant.skin.object)

        const glass = findDraw(draws, d => d.material.name.startsWith('cyber-glass'), `config ${config} glass`)
        expect(glass.material, `config ${config} glass material`).toBe(stdGlass.material)
        expect(glass.attrs, `config ${config} glass attrs`).toBe(stdGlass.attrs)
        expect(glass.material.side, `config ${config} glass side`).toBe(T.FrontSide)

        const driverSeat = findDraw(draws, d => d.material.name.startsWith('cyber-driver-seat'), `config ${config} driver seat`)
        expect(driverSeat.material, `config ${config} driver seat material`).toBe(stdDriverSeat.material)
        expect(driverSeat.attrs, `config ${config} driver seat attrs`).toBe(stdDriverSeat.attrs)

        if (config !== CYBER_CONFIG.tracks) {
          const caliper = findDraw(draws, d => d.name === 'Wheel_Caliper', `config ${config} caliper`)
          expect(caliper.material, `config ${config} caliper material`).toBe(stdCaliper.material)
          expect(caliper.attrs, `config ${config} caliper attrs`).toBe(stdCaliper.attrs)
          expect(caliper.instanced).toBe(stdCaliper.instanced)
          expect(caliper.castShadow).toBe(stdCaliper.castShadow)
          expect(caliper.receiveShadow).toBe(stdCaliper.receiveShadow)
        }

        if (config === CYBER_CONFIG.leviathan) {
          const tonneau = findDraw(draws, d => d.material.name.startsWith('cyber-tonneau'), 'leviathan tonneau')
          expect(tonneau.material, 'leviathan tonneau material').toBe(stdTonneau.material)
          expect(tonneau.attrs, 'leviathan tonneau attrs').toBe(stdTonneau.attrs)
        }

        // Every wheeled variant draw (and every non-track body/linkage draw on Tracks)
        // must hit an already-warmed Standard Cyber pipeline with zero on-the-spot builds.
        for (const draw of draws) {
          if (config === CYBER_CONFIG.tracks && draw.name.startsWith('cyber-track')) continue
          expect(
            hasMatchingStandardDraw(draw),
            `config ${config} tier ${tier} draw ${draw.name} (${draw.material.name}, attrs=${draw.attrs}, instanced=${draw.instanced}, cast=${draw.castShadow}, recv=${draw.receiveShadow})`,
          ).toBe(true)
        }
      }
    } finally {
      for (const item of mounted) item.dispose()
    }
  })

  it('resets source vertexColors when remounting a non-Class-A fallback scene', async () => {
    const file = resolve(import.meta.dirname, '../../src/vehicles/cyber/meshes/cyber-base.glb')
    const { scene } = await parseMeshoptGlb(readFileSync(file))
    const standardSource = await cyberSource(scene)
    const [fallbackBase, fallbackDelta, fallbackWheels] = await loadCyberShape(CYBER_CONFIG.standard)

    const spec = cyberBuildFor(CYBER_CONFIG.standard)
    const skin = new CyberSkin(spec.wheels, spec.shape, CYBER_CONFIG.standard)
    try {
      skin.attachGlbAssets(standardSource, standardSource)
      expect(skin.mapGlbMaterial('CyberGlass').vertexColors).toBe(true)
      expect(skin.mapGlbMaterial('CyberAccent').vertexColors).toBe(true)

      skin.attachGlbAssets(fallbackBase, fallbackWheels!, fallbackDelta)
      expect(skin.mapGlbMaterial('CyberGlass').vertexColors).toBe(false)
    } finally {
      skin.dispose()
    }
  })
})
