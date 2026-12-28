// The instanced shader of the shared body surface is asked for after the landing when no Cyber and no Omega is near
// (src/core/lateVehicleParts.ts, #1477). Bug this catches: a Buggy, hover or jet that gets an instanced part of that
// surface later on, which would then be missing from it in the first second of play.
import { beforeAll, afterEach, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { lateVehiclePartOwners, shaderName } from '../../src/core/lateVehicleParts'
import { initPhysics } from '../../src/core/physics'
import { vehicleShading } from '../../src/core/quality'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { createLiquidState } from '../../src/vehicles/lava'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import type { VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'

beforeAll(initPhysics)
afterEach(() => { params.set(vehicleShading.def.id, vehicleShading.def.default) })

function owner() {
  const root = new T.Group(), callbacks = new Set<VehicleDetail>()
  root.userData.vehicleHeat = createLiquidState()
  root.userData.registerVehicleDetail = (fn: VehicleDetail) => { callbacks.add(fn); return () => callbacks.delete(fn) }
  /** What each detail level wears, by the name its shader is held back by. */
  const worn = (tier: number) => {
    const names = new Map<string, string>()
    for (const remote of [false, true]) for (const distance of [0, 20, 60, 130, 400]) {
      callbacks.forEach(fn => fn(distance, remote, tier))
      root.traverse(o => { const m = o as T.Mesh; if (m.isMesh) for (const material of [m.material].flat()) names.set(shaderName(m, material) ?? '', m.name) })
    }
    return names
  }
  return { root, worn }
}

const late = (names: Map<string, string>) => [...names].filter(([name]) => lateVehiclePartOwners(name).includes('cyber'))

it('tells the instanced body surface from the plain one of the same material', () => {
  params.set(vehicleShading.def.id, 2)
  const body = new T.Group(), steel = () => setRole(new T.MeshStandardMaterial({ color: 0x8899aa, roughness: .4, metalness: .8, name: 'paint' }), 'chrome')
  const plain = new T.Mesh(new T.BoxGeometry(), steel()), arms = new T.InstancedMesh(new T.BoxGeometry(), steel(), 4)
  body.add(plain, arms)
  const drop = applyShowroom(body, () => {})
  try {
    const name = shaderName(arms, arms.material as T.Material)!
    expect(lateVehiclePartOwners(name)).toEqual(['omega', 'cyber'])
    expect(lateVehiclePartOwners(shaderName(plain, plain.material as T.Material)!)).toEqual([])
  } finally { drop() }
})

it('is on no part of the buggy, the hover or the jet', async () => {
  params.set(vehicleShading.def.id, 2)
  const buggy = owner(), skin = new MiraBuggySkin()
  buggy.root.add(skin.object)
  try {
    await skin.ready
    for (const tier of [2, 3]) expect(late(buggy.worn(tier)), 'buggy').toEqual([])
    expect([...buggy.worn(2).keys()].some(name => name.includes('showroom')), 'the buggy wears the showroom surface here').toBe(true)
  } finally { skin.dispose() }
  const sky = owner(), hover = new GameHover(LOWWING_SPEC), jet = new GameJet()
  sky.root.add(hover.object, jet.object)
  hover.attach(); jet.attach()
  jet.near; jet.medium(0); jet.medium(1); jet.far
  try { for (const tier of [2, 3]) expect(late(sky.worn(tier)), 'hover and jet').toEqual([]) }
  finally { hover.dispose(); jet.dispose() }
})
