// No vehicle mesh is drawn through a mirrored transform. three builds a mesh whose world matrix
// has a negative determinant with clockwise front faces, a second render pipeline for the same
// shaders (one per pass: showroom, plain and shadow), each compiled again on a cold entry. A
// mirrored part bakes its mirror into its geometry instead. Bugs it catches: a part added under a
// negative scale (a left wing, a second bowplane) at any detail level, sub form or pose.
import { beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { HeritageHover } from '../../src/vehicles/hovergen/HeritageHover'
import { HERITAGE_DESIGNS } from '../../src/vehicles/hovergen/heritage'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { createLiquidState } from '../../src/vehicles/lava'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import type { VehicleDetail } from '../../src/vehicles/skins/mergeStatic'
import { Tank } from '../../src/vehicles/Tank'
import { harness } from './harness'

beforeAll(initPhysics)

function owner() {
  const root = new T.Group()
  root.userData.vehicleHeat = createLiquidState()
  const callbacks = new Set<VehicleDetail>()
  root.userData.registerVehicleDetail = (fn: VehicleDetail) => { callbacks.add(fn); return () => callbacks.delete(fn) }
  /** Every detail level a vehicle shows, near and remote: what a cold entry may draw. */
  const sweep = (check: () => void) => {
    for (const remote of [false, true]) for (const distance of [0, 20, 60, 130, 400]) {
      callbacks.forEach(fn => fn(distance, remote, 2)); check()
    }
  }
  return { root, sweep }
}

/** Every mesh below `root`, shown or not (a hidden one is still built for and compiled). */
function mirrored(root: T.Object3D): string[] {
  root.updateMatrixWorld(true)
  const out: string[] = []
  root.traverse(o => {
    if (!(o as T.Mesh).isMesh || o.matrixWorld.determinant() > 0) return
    const path = []; for (let x: T.Object3D | null = o; x && x !== root; x = x.parent) path.push(x.name || x.type)
    out.push(path.join('<'))
  })
  return out
}

it('draws the buggy at every detail level without a mirrored mesh', async () => {
  const { root, sweep } = owner(), skin = new MiraBuggySkin()
  root.add(skin.object)
  try {
    await skin.ready
    sweep(() => expect(mirrored(root)).toEqual([]))
  } finally { skin.dispose() }
})

it('draws the hover, its sub form and the heritage hovers without a mirrored mesh', () => {
  const { root, sweep } = owner(), hover = new GameHover(LOWWING_SPEC)
  root.add(hover.object); hover.attach()
  const heritage = HERITAGE_DESIGNS.flatMap(d => ([0, 1, 2] as const).map(level => new HeritageHover(d, level, true)))
  for (const h of heritage) { root.add(h.object); h.showroom() }
  try {
    // The sub form (the torpedo's bowplanes and thrusters), with its fittings in detail and not.
    const sub = (hover as unknown as { subLevels?: { setSubDetail(on: boolean): void }[] }).subLevels ?? []
    expect(sub.length).toBe(3)
    for (const on of [false, true]) {
      sub[0].setSubDetail(on)
      sweep(() => expect(mirrored(root)).toEqual([]))
    }
  } finally { hover.dispose(); for (const h of heritage) h.dispose() }
})

it('draws the jet at every detail level and gear pose without a mirrored mesh', () => {
  const { root, sweep } = owner(), jet = new GameJet()
  root.add(jet.object); jet.attach()
  try {
    jet.near; jet.medium(0); jet.medium(1); jet.far
    sweep(() => expect(mirrored(root)).toEqual([]))
  } finally { jet.dispose() }
})

it('draws the game tank without a mirrored mesh', () => {
  const h = harness(), tank = new T.Group()
  const v = new Tank(h.game, h.terrain, new T.Vector3(0, 2, 0))
  tank.add(v.object)
  try { expect(mirrored(tank)).toEqual([]) } finally { v.dispose() }
})
