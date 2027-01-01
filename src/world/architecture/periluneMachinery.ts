import { Mesh, Quaternion, Vector3, type Group, type Material } from 'three/webgpu'
import { PERILUNE_PERIODS } from '../../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, RAPIER, TIMBER_GROUPS } from '../../core/physics'
import { drain } from '../../core/sliced'
import { waterTime } from '../water/seaWaves'
import type { SpaceBasePlan } from './grammar'
import { bridge, raceLanes, sweeper, type Point } from './lunarCircuit'
import { buildMergedSolidBuffer, spaceBaseGeometrySteps, type SolidDetail } from './meshBuilder'

const period = PERILUNE_PERIODS
const tau = Math.PI*2
const armHeight = 1.15, armHalf = .86
const deckLength = bridge.length/2-.035
const vertical = new Vector3(0,1,0)

// A bevel runs down both edges of the beam. The bright bands on the
// shielded ends make the approaching tip readable against the ground.
const rotor: SolidDetail = m => {
  const { radius, hub } = sweeper
  const point = (x: number, z: number, y: number): Point => [x,armHeight+y,z]
  m.addBox('trim', 0, armHeight, 0, radius-.1, .53, armHalf)
  for (const side of [-1,1]) {
    const z = side*armHalf
    m.addQuad('shell', point(-radius,z,.53), point(radius,z,.53),
      point(radius,z*.72,.76), point(-radius,z*.72,.76))
    m.addBox('accent', side*(radius-1.1), armHeight, 0, 1.1, .74, armHalf+.05)
    m.addBox('glow', side*(radius-.48), armHeight, 0, .14, .76, armHalf+.07)
    m.addBox('glow', 0, armHeight+.14, z, radius-2.2, .1, .025)
    for (let i=4; i<15; i+=2) m.addBox('accent', side*i, armHeight+.78, 0, .29, .045, .52, -.32)
  }
  m.addBox('shell', 0, armHeight+.64, 0, radius-2.2, .12, armHalf*.72)
  m.addCylinder('trim', 0, 0, 0, hub, hub, 2.5, 32)
  m.addCylinder('shell', 0, 2.5, 0, hub, hub-.35, .35, 32)
  for (let i=0; i<16; i++) {
    const a = tau*i/16
    m.addBox('accent', hub*Math.cos(a), 2.22, -hub*Math.sin(a), .35, .34, .26, a)
  }
  m.addCylinder('trim', 0, 2.85, 0, 1.9, 1.9, .12, 24)
  m.addCylinder('glow', 0, 2.97, 0, 1.42, 1.42, .14, 24)
  m.addCylinder('shell', 0, 3.11, 0, 1.28, .82, .4, 12)
}

const slab: SolidDetail = m => {
  const w = bridge.half
  m.addBox('deck', 0, -.64, 0, w, .64, deckLength)
  for (const side of [-1,1]) {
    m.addBox('accent', side*(w-.44), .01, 0, .44, .01, deckLength)
    m.addBox('glow', side*w, -.3, 0, .03, .12, deckLength-.2)
    m.addBox('shell', 0, -.54, side*deckLength, w, .54, .01)
    for (let z=-8; z<=8; z+=4) {
      m.addBox('shell', side*1.3, .013, z, 1.55, .012, .24, side*.48)
      m.addBox('trim', side*w, -.85, z, .08, .3, .32)
    }
  }
}

interface Machine {
  mesh: Mesh
  body?: RAPIER.RigidBody
}

/** One opaque draw per moving part. Mesh and solver target always come
 * from the same room time. The static station owns the material. */
export class PeriluneMachinery {
  private readonly lanes = raceLanes()
  private readonly machines: Machine[]
  private readonly rotation = new Quaternion()
  private readonly position = new Vector3()
  private last = NaN
  private tileX = NaN
  private tileZ = NaN

  constructor(private world: RAPIER.World, root: Group, plan: SpaceBasePlan, material: Material) {
    const geometry = (detail: SolidDetail) =>
      buildMergedSolidBuffer(drain(spaceBaseGeometrySteps(plan, 1, false, undefined, detail)))
    const arm = geometry(rotor), deck = geometry(slab)
    this.machines = Array.from({ length: bridge.count+1 }, (_, i) => {
      const mesh = new Mesh(i ? deck : arm, material)
      mesh.name = i ? 'perilune-slider-'+i : 'perilune-sweeper'
      mesh.receiveShadow = true
      mesh.castShadow = true
      root.add(mesh)
      return { mesh }
    })
    this.step(NaN, root.position.y, NaN, root.rotation.y)
  }

  private attach(isDeck: boolean) {
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
    if (isDeck) {
      // Match the static road's welded top. A cuboid's end face can
      // catch a compressed chassis and punt it upward at a flat seam.
      const w = bridge.half, d = bridge.length/2
      const vertices = new Float32Array([-w,0,d, w,0,d, w,0,-d, -w,0,-d])
      const indices = new Uint32Array([0,1,2,0,2,3])
      this.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices,indices,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setFriction(.95).setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)), body)
    } else {
      // Like a tree trunk the arm pushes the chassis, never the suspension.
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(sweeper.radius, .7, armHalf)
        .setTranslation(0,armHeight,0).setCollisionGroups(TIMBER_GROUPS), body)
      this.world.createCollider(RAPIER.ColliderDesc.cylinder(1.7,sweeper.hub)
        .setTranslation(0,1.7,0).setCollisionGroups(TIMBER_GROUPS), body)
    }
    return body
  }

  step(x: number, y: number, z: number, yaw: number, now = waterTime()) {
    if (!Number.isFinite(now)) return
    const angle = tau*(now%period.rotor)/period.rotor
    const slide = bridge.travel*Math.sin(tau*(now%period.bridge)/period.bridge)
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const physical = Number.isFinite(x) && Number.isFinite(z)
    // A clock handoff, a pause or a wrap must not give Rapier a kilometre
    // of kinematic motion in one tick. Rebase only the machinery.
    const rebase = x !== this.tileX || z !== this.tileZ || Math.abs(now-this.last) > 3*FIXED_DT
    this.tileX = x
    this.tileZ = z
    this.last = now
    for (let i=0; i<this.machines.length; i++) {
      const part = this.machines[i], mesh = part.mesh
      const u = i ? this.lanes.crossing + (i%2 ? slide : -slide) : this.lanes.back
      const v = i ? bridge.start+(i-.5)*bridge.length : sweeper.z
      mesh.position.set(u,0,v)
      mesh.rotation.y = i ? 0 : angle
      if (!physical) {
        if (part.body) this.world.removeRigidBody(part.body)
        part.body = undefined
        continue
      }
      const place = this.position.set(x+c*u+s*v,y,z-s*u+c*v)
      const rotation = this.rotation.setFromAxisAngle(vertical,yaw+mesh.rotation.y)
      const fresh = !part.body
      const body = part.body ??= this.attach(i !== 0)
      if (fresh || rebase) {
        body.setTranslation(place, false)
        body.setRotation(rotation, false)
      }
      body.setNextKinematicTranslation(place)
      body.setNextKinematicRotation(rotation)
    }
  }

  dispose() {
    for (const part of this.machines) if (part.body) this.world.removeRigidBody(part.body)
    this.machines[0].mesh.geometry.dispose()
    this.machines[1].mesh.geometry.dispose()
  }
}
