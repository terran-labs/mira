import { beforeAll, expect, it, vi } from 'vitest'
import { Group, MeshStandardMaterial, Vector3 } from 'three/webgpu'
import { PERILUNE_PERIODS } from '../../shared/params'
import { captureWorldClocks, holdWorldClocks } from '../../src/core/clock'
import { setWaterClock } from '../../src/world/water/seaWaves'
import { ARCH_PALETTES } from '../../src/world/architecture/grammar'
import { PeriluneMachinery } from '../../src/world/architecture/periluneMachinery'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { offset, bridge, jumps, lunarCircuit, raceLanes, roadMesh, sweeper } from '../../src/world/architecture/lunarCircuit'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
const roads = lunarCircuit(() => -45)
const rows = (id: string) => roads.find(r => r.id === id)!.rows

it('separates the jump lanes and joins both banks to the moving crossing', () => {
  for (const a of jumps) for (const b of jumps) {
    if (a === b) continue
    const width = rows('jump'+a.degrees)[0].half + rows('jump'+b.degrees)[0].half
    // The open ground between the decks fits another full lane.
    expect(Math.abs(a.x-b.x)-width).toBeGreaterThan(width)
  }
  // Walk every join once, including the last one back to the first.
  // Only a paired flight or the moving bridge can interrupt the surface.
  for (const [index, road] of roads.entries()) {
    const next = roads[(index+1)%roads.length]
    const end = road.rows.at(-1)!, start = next.rows[0]
    const jump = jumps.find(j => road.id === 'jump'+j.degrees)
    if (jump) {
      expect(next.id).toBe('land'+jump.degrees)
      expect(start.centre[2]-end.centre[2]).toBeCloseTo(jump.direction*jump.gap)
      expect(start.centre[1]).toBeCloseTo(end.centre[1])
      expect(start.up[2]).toBeCloseTo(-end.up[2])
    } else if (road.id !== 'bridge-in') {
      for (const side of [-1,0,1]) for (let i=0; i<3; i++) {
        expect(offset(end,side*end.half)[i],road.id).toBeCloseTo(offset(start,side*start.half)[i])
        expect(end.right[i]).toBeCloseTo(start.right[i])
        expect(end.up[i]).toBeCloseTo(start.up[i])
      }
    }
  }
  const approach = rows('bridge-in').at(-1)!.centre, exit = rows('access')[0].centre
  expect(approach[0]).toBeCloseTo(exit[0])
  expect(exit[2]-approach[2]).toBeCloseTo(bridge.count*bridge.length)
})

for (const jump of jumps) it.each([[9.81,1],[1.62,1],[9.81,-1],[1.62,-1]])('clears the '+jump.degrees+' degree gap at %f m/s² in direction %i', (gravity,sign) => {
  const h = harness(gravity, false)
  try {
    const { x, degrees, gap } = jump
    const direction = jump.direction*sign
    const lip = jump.lip + (sign > 0 ? 0 : jump.direction*gap)
    const start = lip-direction*50
    const mesh = roadMesh(roads)
    h.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices, mesh.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
    h.world.step()
    const down = { x: 0, y: -1, z: 0 }
    for (const side of [-8,0,8]) {
      const ray = new RAPIER.Ray({ x: x+side, y: 20, z: lip+direction*gap/2 }, down)
      expect(h.world.castRay(ray, 26, true)).toBeNull()
    }
    Object.assign(h.terrain, { heightAt: () => -45, liquidHeightAt: () => -Infinity, liquidKindAt: () => null })
    const buggy = new MiraBuggy(h.game, h.terrain, new Vector3(x, 1, start))
    buggy.isLocal = false
    if (direction > 0) buggy.body.setRotation({ x:0, y:1, z:0, w:0 }, true)
    h.step(buggy, 90)
    const seq = buggy.teleportSeq
    buggy.body.setLinvel({ x:0, y:0, z:direction*19 }, true)
    let flight = false
    const end = (sign > 0 ? rows('land'+degrees).at(-1)! : rows('jump'+degrees)[0]).centre[2]
    for (let i = 0; i < 1200; i++) {
      const p = buggy.body.translation()
      if (direction*(p.z-end) > 0 || p.y < -2) break
      if (direction*(p.z-lip) > 1 && !buggy.wheelsGrounded) flight = true
      if (flight && direction*(p.z-lip) > gap && buggy.wheelsGrounded >= 2) {
        expect(buggy.teleportSeq).toBe(seq)
        expect(Math.abs(p.x-x)).toBeLessThan(rows('land'+degrees)[0].half)
        return
      }
      h.step(buggy)
    }
    throw Error('No touchdown on landing strip at '+JSON.stringify(buggy.body.translation()))
  } finally { h.world.free() }
})

it('turns an outward roll uphill on both shoulders', () => {
  for (const id of ['west','hook','north','approach','jump7','land9']) {
    const r = rows(id)[Math.floor(rows(id).length/2)]
    for (const side of [-1,1]) {
      const rise = (f: number) => offset(r,side*r.half*f)
        .reduce((sum,p,j) => sum + (p-r.centre[j])*r.up[j],0)
      expect(rise(.85)).toBeGreaterThan(rise(.7))
      expect(rise(1)-rise(.85)).toBeGreaterThan(rise(.85)-rise(.7))
    }
  }
})

function machines(world: RAPIER.World) {
  const root = new Group()
  const material = new MeshStandardMaterial()
  const race = new PeriluneMachinery(world, root, {
    archetype: 'geodesic-overpass', title: 'Perilune', subtitle: '', seed: 0, perilune: true,
    palette: ARCH_PALETTES.moon, footprintRadius: 600, primitives: [],
    scaleVehiclePose: { x:0, y:0, z:0, yaw:0 },
  }, material)
  return { root, race, dispose() { race.dispose(); material.dispose() } }
}

it('agrees across room joins, freezes while paused and rebases without sweeping across a tile', () => {
  const a = harness(9.81,false), b = harness(9.81,false)
  const first = machines(a.world), second = machines(b.world)
  const perf = vi.spyOn(performance, 'now')
  let time = 1_800_000_002
  const poses = (world: RAPIER.World) => {
    const values: number[] = []
    world.forEachRigidBody(body => {
      expect(body.isKinematic()).toBe(true)
      const p = body.translation(), q = body.rotation()
      values.push(p.x,p.y,p.z,q.x,q.y,q.z,q.w)
    })
    expect(values.length).toBe(7*(1+bridge.count))
    expect(values.every(Number.isFinite)).toBe(true)
    return values
  }
  try {
    perf.mockReturnValue(100)
    setWaterClock(() => time)
    perf.mockReturnValue(2100)
    const tick = () => {
      first.race.step(22,3,12,Math.PI/2)
      a.world.step()
      return poses(a.world)
    }
    const before = tick()
    time += .5
    const active = tick()
    expect(active).not.toEqual(before)
    second.race.step(22,3,12,Math.PI/2)
    b.world.step()
    expect(poses(b.world)).toEqual(active)
    const restore = holdWorldClocks(captureWorldClocks())
    try {
      time += 33
      expect(tick()).toEqual(active)
    } finally { restore() }
    expect(tick()).not.toEqual(active)
    first.race.step(4022,3,12,Math.PI/2)
    a.world.step()
    // Allow one float32 position rounding at the new world coordinate.
    a.world.forEachRigidBody(body => expect(Math.abs(body.linvel().x)*FIXED_DT)
      .toBeLessThanOrEqual(Math.abs(body.translation().x)*2**-23))
    first.race.step(NaN,3,NaN,0)
    expect(a.world.colliders.len()).toBe(0)
    expect(a.world.bodies.len()).toBe(0)
  } finally {
    perf.mockRestore()
    setWaterClock(() => 0)
    first.dispose()
    second.dispose()
    expect(b.world.colliders.len()).toBe(0)
    a.world.free()
    b.world.free()
  }
})

it('moves the only wheel support across the bridge gap and bumps a stationary Buggy by contact', () => {
  const h = harness(9.81,false)
  const { race, root, dispose } = machines(h.world)
  try {
    const { back, crossing } = raceLanes()
    const mesh = roadMesh(roads)
    h.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices,mesh.indices,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
    Object.assign(h.terrain, { heightAt: () => -45, liquidHeightAt: () => -Infinity, liquidKindAt: () => null })
    const centre = new RAPIER.Ray({ x:crossing, y:2, z:bridge.start+bridge.length/2 }, { x:0,y:-1,z:0 })
    race.step(0,0,0,0,PERILUNE_PERIODS.bridge/4)
    h.world.step()
    expect(h.world.castRay(centre,3,true)).toBeNull()
    centre.origin.x = root.children[1].position.x
    expect(h.world.castRay(centre,3,true)?.timeOfImpact).toBeCloseTo(2)
    race.step(0,0,0,0,0)
    h.world.step()
    centre.origin.x = crossing
    expect(h.world.castRay(centre,3,true)?.timeOfImpact).toBeCloseTo(2)
    const buggy = new MiraBuggy(h.game,h.terrain,new Vector3(back-11,1,sweeper.z-13))
    buggy.isLocal = false
    h.step(buggy,80)
    const seq = buggy.teleportSeq
    let touched = false, fell = false
    // A car just behind the tip waits nearly half a revolution for
    // contact. Allow that full sweep and a second to leave the road.
    for (let i=1; i*FIXED_DT <= PERILUNE_PERIODS.rotor/2+1; i++) {
      race.step(0,0,0,0,i*FIXED_DT)
      h.step(buggy)
      const p = buggy.body.translation()
      if (touched && p.y < -1 && Math.abs(p.x-back) > rows('return').at(-1)!.half) fell = true
      for (let j=0; j<buggy.body.numColliders(); j++) {
        h.world.contactPairsWith(buggy.body.collider(j), other => {
          if (other.parent()?.isKinematic()) h.world.contactPair(buggy.body.collider(j),other,manifold => {
            if (manifold.numSolverContacts()) touched = true
          })
        })
      }
    }
    expect(touched).toBe(true)
    expect(fell).toBe(true)
    expect(buggy.teleportSeq).toBe(seq)
  } finally { dispose(); h.world.free() }
})

it.each([[9.81,1],[9.81,-1],[1.62,1],[1.62,-1]])('crosses both moving decks at gravity %f in direction %i', (gravity,sign) => {
  const h = harness(gravity,false)
  const { race, dispose } = machines(h.world)
  try {
    const { crossing } = raceLanes()
    const mesh = roadMesh(roads)
    h.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices,mesh.indices,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
    Object.assign(h.terrain, { heightAt: () => -45, liquidHeightAt: () => -Infinity, liquidKindAt: () => null })
    const speed = gravity < 2 ? 16 : 22, lead = 6
    const edge = bridge.start+(sign > 0 ? 0 : bridge.count*bridge.length)
    const buggy = new MiraBuggy(h.game, h.terrain, new Vector3(crossing,1,edge-sign*lead))
    buggy.isLocal = false
    if (sign > 0) buggy.body.setRotation({x:0,y:1,z:0,w:0},true)
    h.world.step()
    h.step(buggy, 80)
    buggy.body.setLinvel({x:0,y:0,z:sign*speed},true)
    const seq = buggy.teleportSeq
    const length = bridge.count*bridge.length
    for (let i=0; i*FIXED_DT<(length+2*lead)/speed+1; i++) {
      race.step(0,0,0,0,i*FIXED_DT-(lead+length/2)/speed)
      h.step(buggy)
      const p = buggy.body.translation()
      if(i%20===0) console.log('cross',gravity,sign,i,p.x,p.y,p.z,buggy.wheelsGrounded)
      expect(p.y,JSON.stringify(p)).toBeGreaterThan(0)
      if ((p.z-edge)*sign > length+4 && buggy.wheelsGrounded >= 2) {
        expect(buggy.teleportSeq).toBe(seq)
        return
      }
    }
    throw Error('Did not reach solid road after the moving bridge')
  } finally { dispose(); h.world.free() }
})

it.each([[9.81,1],[9.81,-1],[1.62,1],[1.62,-1]])('passes the turning arm at gravity %f in direction %i', (gravity, sign) => {
  const h = harness(gravity,false)
  const {race,dispose} = machines(h.world)
  try {
    const { back } = raceLanes()
    const mesh = roadMesh(roads)
    h.world.createCollider(RAPIER.ColliderDesc.trimesh(mesh.vertices,mesh.indices,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
    Object.assign(h.terrain,{heightAt: () => -45, liquidHeightAt: () => -Infinity, liquidKindAt: () => null})
    const speed = 24, run = sweeper.radius+3
    const buggy = new MiraBuggy(h.game,h.terrain,new Vector3(back-sign*8,1,sweeper.z-sign*run))
    buggy.isLocal = false
    if (sign>0) buggy.body.setRotation({x:0,y:1,z:0,w:0},true)
    h.world.step()
    h.step(buggy,90)
    buggy.body.setLinvel({x:0,y:0,z:sign*speed},true)
    const seq = buggy.teleportSeq
    for (let i=0; i<180; i++) {
      // Reach the hub as the arm lines up with the road.
      race.step(0,0,0,0,PERILUNE_PERIODS.rotor/4-run/speed+i*FIXED_DT)
      h.step(buggy)
      const p = buggy.body.translation()
      if (sign*(p.z-sweeper.z)>run && buggy.wheelsGrounded>=2) {
        expect(buggy.teleportSeq).toBe(seq)
        expect(Math.abs(p.x-back)).toBeLessThan(rows('return').at(-1)!.half)
        return
      }
    }
    throw Error('Failed to pass rotor at '+JSON.stringify(buggy.body.translation()))
  } finally { dispose(); h.world.free() }
})
