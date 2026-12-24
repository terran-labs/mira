/**
 * Shared by the vegetation contact tests (issue 1011): plant one kind's recorded hard shape the two
 * ways the game plants a plant, and read where a strut is at a height.
 */
import * as THREE from 'three/webgpu'
import type { RAPIER } from '../../src/core/physics'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { type HardShape, type HardStrut, mainTrunk } from '../../src/world/terrain/hardParts'
import { chainShape } from '../../src/world/terrain/plantChain'

export const RIG_WORLD = 2048

/** Where a strut's centre line is at height `y`, unit frame; undefined if it does not reach it. */
export function strutAt(strut: HardStrut, y: number): { x: number; z: number; r: number } | undefined {
  const p = strut.points
  for (let i = 4; i < p.length; i += 4) {
    const y0 = p[i - 3], y1 = p[i + 1]
    if (y < Math.min(y0, y1) || y > Math.max(y0, y1) || y1 === y0) continue
    const t = (y - y0) / (y1 - y0)
    return { x: p[i - 4] + (p[i] - p[i - 4]) * t, z: p[i - 2] + (p[i + 2] - p[i - 2]) * t, r: p[i - 1] + (p[i + 3] - p[i - 1]) * t }
  }
  return undefined
}

/** A stand-in drawn shape for the chain a spring plant is registered with: a column of the trunk's size. */
export function columnChain(shape: HardShape) {
  const trunk = mainTrunk(shape)!
  const r = Math.max(0.05, trunk.points[3]), top = Math.max(0.5, shape.height)
  const pos: number[] = []
  for (let ring = 0; ring <= 16; ring++) for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2
    pos.push(Math.cos(a) * r, (ring / 16) * top, Math.sin(a) * r)
  }
  return chainShape(pos, top)
}

export interface Planted {
  physics: AstraFloraPhysics
  /** The lean the game would draw the plant with; identity for a static tree. */
  tilt: THREE.Quaternion
  /** Call once a step before the world steps, as the game does. */
  step(body: RAPIER.RigidBody, dt: number): void
}

/** Plant `shape` at (x, 0, z) at unit scale, turned by `yaw`, as a streamed static tree or as a spring plant. */
export function plant(world: RAPIER.World, shape: HardShape, how: 'static' | 'spring', x = 0, z = 0, yaw = 0): Planted {
  const physics = new AstraFloraPhysics(world, RIG_WORLD)
  const tilt = new THREE.Quaternion()
  if (how === 'static') {
    physics.setSites(RIG_WORLD, [{ x, y: 0, z, radius: 0.1, height: shape.height, hard: { shape, girth: 1, scale: 1, yaw } }], [])
    return { physics, tilt, step: body => { const p = body.translation(); physics.syncColliders(p.x, p.z) } }
  }
  physics.setSites(RIG_WORLD, [], [{ x, y: 0, z, yaw, girth: 1, scale: 1, radius: shape.height, shape: columnChain(shape), hard: shape, tilt }])
  return { physics, tilt, step: (body, dt) => physics.stepSprings(body, dt) }
}

/** How far a lean quaternion is from upright, radians. */
export function leanOf(tilt: THREE.Quaternion): number {
  return 2 * Math.acos(Math.min(1, Math.abs(tilt.w)))
}
