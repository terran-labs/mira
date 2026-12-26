import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { faunaRange } from '../../../../shared/faunaParams'
import { geckoResident, geckoWildlife } from './geckoWildlife'
import * as T from 'three/webgpu'
import { GroundShade } from '../../creatures/groundShade'
import { FaunaBatch } from '../../creatures/worldFauna/batch'
import { geckoPalette, sculptGecko } from './geckoModel'
import { nearestImage } from '../../../../shared/wrap'
import { GeckoConcert } from '../../../audio/GeckoBand'
import { pulse, roles, type Pulse, type Role } from '../../../audio/geckoJam'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import { rng } from '../noise'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { Perch } from './flora'
import type { Plant } from './grove'
import { createMoss, mossWave } from './geckoMoss'
import { dayNow } from '../../sky/dayCycle'
import { fitWall, type Circle } from './geckoSites'

const { sin, cos, PI } = Math
const tau = PI * 2
const up = new T.Vector3(0, 1, 0)
const colors = [0x21ffcf, 0xffac45, 0x86ff61, 0xc48aff, 0x43dbff]
type Host = { p: Plant; tilt: T.Quaternion; tiers: { mesh: T.InstancedMesh }[] }

export function performanceAt(beat: Pulse, role: Role, angle: number) {
  const hit = beat[role]
  return {
    throat: 1 + hit * .68,
    jaw: hit * (role === 'chirpLead' || role === 'snareClick' ? .112 : .052),
    hop: beat.bounce ** 4 * (role === 'dancer' ? .24 : .054),
    glow: .19 + 1.3 * beat.kick + .92 * beat.snareClick + beat.bass * (.5 + .5 * cos(beat.wave - angle)),
  }
}

/** Fit four contacts at each end of the path once, in the plant's unbent frame. */
function plantFeet(perch: Perch, plant: T.Mesh) {
  const front = perch.end.clone().sub(perch.start).normalize()
  const side = front.clone().cross(perch.normal).normalize()
  const out = side.clone().cross(front).normalize()
  const ray = new T.Raycaster(new T.Vector3(),out.clone().negate(),0,.58)
  const foot = (p: T.Vector3, end: number, s: number) => {
    ray.ray.origin.copy(p).addScaledVector(front,(end > 0 ? .24 : -.39)*.68)
      .addScaledVector(side,s*.39*.68).addScaledVector(out,.26)
    const hit = ray.intersectObject(plant,false)[0]
    return hit ? T.MathUtils.clamp((.26-hit.distance)/.68,-.26,.16) : 0
  }
  return [-1,1].flatMap(s => [-1,1].map(e => [foot(perch.start,e,s),foot(perch.end,e,s)]))
}

export function createGeckos(scene: T.Scene, sampler: HeightSampler, items: Host[],
  prepared: { circles: Circle[]; bank: ReadonlyMap<string, AudioBuffer>; searchMs: number },
  caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>, game?: Game) {
  const { size, seed } = sampler.data
  const { circles: sites, bank, searchMs } = prepared
  const concert = new GeckoConcert(sites, size, bank, dayNow)
  const stop = sites.flatMap(site => site.wall && caves
    ? [caves.watchInterior(site.wall.cave, rock => fitWall(site, rock))] : [])
  const random = rng(seed ^ 1388)
  const pathsByHost: { perch: Perch; host?: Host; site?: Circle; phase: number }[] = []
  for (const site of sites) if (site.wall) pathsByHost.push({ site, perch: site.wall, phase: random() * tau })
  for (const host of items) {
    const paths = host.tiers[0].mesh.geometry.userData.perches as Perch[] | undefined
    if (!paths?.length || random() > .42) continue
    pathsByHost.push({ host, perch: paths[Math.floor(random() * paths.length)], phase: random() * tau })
  }
  const contacts = new Map<Perch,number[][]>()
  const climbs = pathsByHost.map(c => {
    const origin = c.host?.p ?? c.perch.start
    if (c.host && !contacts.has(c.perch)) {
      const mesh = c.host.tiers[0].mesh
      contacts.set(c.perch,plantFeet(c.perch,new T.Mesh(mesh.geometry,mesh.material)))
    }
    return { ...c, feet: contacts.get(c.perch), resident: geckoResident(origin.x, origin.y, origin.z, .68*(c.host?.p.scale ?? 1)) }
  })
  const mobile = resolvedQualityProfile() === 'mobile'
  const palette = geckoPalette(mobile), batch = new FaunaBatch(), top = new T.Group()
  top.name = 'Mire geckos'
  scene.add(top)
  // The same small cast wears each visible circle and the nearby climbing paths.
  const cast = Array.from({length: mobile ? 12 : 20}, (_,i) => {
    const actor = batch.alike(sculptGecko, () => sculptGecko({mobile,palette,batch,random}))
    actor.root.userData.afloat = i >= roles.length
    actor.root.userData.voice = new T.Vector4()
    top.add(actor.root)
    return actor
  })
  let under = sites[0]
  const ground = (x: number,z: number) => under?.ground(x,z) ?? 0
  batch.build(top,palette.fur,palette.polished,!mobile,ground)
  const toes = new GroundShade(Array.from({length: roles.length*4}, () =>
    ({ x:0, z:0, long:.17, wide:.142, low:0, close:1.3 })),ground,mobile)
  top.add(toes.mesh)
  const contact = new T.Object3D()
  function footShadows() {
    toes.begin()
    for (let i=0;i<roles.length;i++) {
      const actor = cast[i], body = actor.root
      contact.visible = body.visible && !body.userData.afloat && body.userData.level === 0
      for (let k=0;k<4;k++) {
        const {end,side,elbow,foot} = actor.legs[k]
        const lift = actor.hips.position.y-.159 + (end>0 ? actor.chest.position.y-.034 : 0)
        contact.position.set(end>0 ? .24 : -.39,lift+elbow.position.y+foot.position.y+.115,side*.39)
          .applyQuaternion(body.quaternion).add(body.position)
        toes.lay(i*4+k,contact,0,0)
      }
    }
    toes.end()
  }
  for (const mesh of top.children) {
    if (!(mesh instanceof T.SkinnedMesh)) continue
    const actor = cast.find(a => mesh.skeleton.bones.some(b => b.id === a.hips.id))
    if (actor) mesh.userData.geckoVoice = actor.root.userData.voice
  }
  const root = new T.Matrix4(), scale = new T.Vector3()
  const forward = new T.Vector3(), normal = new T.Vector3(), right = new T.Vector3()
  const base = new T.Vector3(), parent = new T.Matrix4(), gaze = new T.Vector3()
  const bounds = new T.Sphere(), accent = new T.Color()
  let used = 0
  function perform(i: number, beat: Pulse, time: number, turn: number, alarm: number,
    feet: number[][] | undefined, dart: number, solo: boolean, eye: Vec3Like) {
    if (used >= cast.length) return
    const actor = cast[used++], body = actor.root
    body.visible = true
    body.userData.afloat = solo
    root.decompose(body.position, body.quaternion, body.scale)
    const d = Math.hypot(eye.x-body.position.x,eye.y-body.position.y,eye.z-body.position.z)/body.scale.x
    body.userData.level = d < 3.5 ? 0 : d < 10 ? 1 : 2
    const role = roles[i], hit = solo ? 0 : beat[role]
    const action = performanceAt(beat,role,0)
    const sway = solo ? .22*sin(2*time) : beat.sway*(i%2 ? 1 : -1)
    const lift = solo ? 0 : action.hop
    const jump = Math.max(0,lift-.082)
    const lean = lift-jump-.045*alarm
    actor.hips.position.set(-.29,.159+lean+jump,.042*sway)
    actor.chest.position.set(.43,.034+.034*hit,-.063*sway)
    actor.neck.rotation.set(.08*sway,turn+.22*sway,.12*hit-.28*alarm)
    actor.skull.rotation.z = .048*Math.sin(time*3)+.086*hit
    actor.sac.scale.setScalar(solo ? 1+.042*sin(time*3) : action.throat)
    actor.jaw.rotation.z = solo ? 0 : -action.jaw*2.25
    accent.setHex(colors[i])
    body.userData.voice.set(accent.r,accent.g,accent.b,hit)
    for (let j=0;j<actor.tail.length;j++) actor.tail[j].rotation.y = .19*sway+.09*sin(time*4-j*.62)
    for (let k=0;k<actor.legs.length;k++) {
      const leg = actor.legs[k], {side,end} = leg
      const pair = feet?.[k]
      const floor = pair ? pair[0]+(pair[1]-pair[0])*dart : 0
      const tap = solo ? .042*4*dart*(1-dart)*Math.max(0,sin(time*34)*side*end)
        : .071*Math.max(0,sway*side*end)**3
      // Counter the exact hip/chest offsets at the wrist, leaving only the intended step.
      const dy = floor+tap-lean-(end > 0 ? .034*hit : 0)
      const dz = (end > 0 ? .021 : -.042)*sway
      leg.elbow.position.set(-end*.105,-.023+dy*.4,side*.161+dz*.5)
      leg.foot.position.set(end*.18,-.092+dy*.6,side*.025+dz*.5)
    }
  }

  // Keep the cushions fixed on the sampled ground as a wave travels around them.
  const moss = createMoss(scene, sites, random)
  const stages = sites.map((site, index) => {
    const floor = (x: number, z: number) => site.ground(site.x + x, site.z + z) - site.y
    const pads = moss.pads[index]
    const players = roles.map((role, i) => {
      const a = tau * i / roles.length, x = 1.48 * sin(a), z = -1.48 * cos(a)
      const n = new T.Vector3(floor(x - .5, z) - floor(x + .5, z), 1,
        floor(x, z - .5) - floor(x, z + .5)).normalize()
      const y = floor(x, z)
      const resident = geckoResident(site.x + x, site.y + y, site.z + z)
      resident.root.rotation.y = -a - PI/2
      const tilt = new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(up,n))
      const frame = new T.Matrix4().makeRotationY(-a-PI/2).premultiply(tilt)
      const feet = [-1,1].flatMap(s => [-1,1].map(e => {
        const foot = new T.Vector3(e > 0 ? .24 : -.39,0,s*.39).applyMatrix4(frame)
        const h = floor(x+foot.x,z+foot.z)-y-foot.y
        return [h,h]
      }))
      return { x,y,z,a,role,resident,tilt,feet }
    })
    return { site, pads, players }
  })
  const residents = [...stages.flatMap(s => s.players.map(p => p.resident)), ...climbs.map(c => c.resident)]
  const wildlife = geckoWildlife(game,residents,sites,size,resolvedQualityProfile() === 'mobile')
  return {
    sites, stages, climbs, concert, searchMs, cast, batch, footShadows,
    *warm(matrix: T.Matrix4, _camera: T.Camera) {
      if (wildlife.fields) yield* wildlife.fields.warm()
      yield moss.warm(matrix)
      yield* batch.warmMeshes(_camera)
      yield toes.mesh
    },
    update(dt: number, eye: Vec3Like, small: boolean, target = eye, frustum?: T.Frustum) {
      used = 0
      for (const actor of cast) actor.root.visible = false
      const clock = concert.clock()
      const { seconds, cheering } = clock
      wildlife.update(dt, seconds)
      const beat = pulse(seconds, cheering)
      mossWave(beat, moss.wave.value)
      for (const { site, pads, players } of stages) {
        pads.visible = false
        const x = nearestImage(site.x, eye.x, size), z = nearestImage(site.z, eye.z, size)
        const distance = Math.hypot(x - eye.x, z - eye.z, site.y - eye.y)
        if (!faunaRange.value || distance > (small ? 47 : 69) || used > 0) continue
        if (frustum && !frustum.intersectsSphere(bounds.set(base.set(x, site.y, z), 3.6))) continue
        under = site
        pads.position.set(x, site.y, z)
        pads.visible = true
        for (const [i, p] of players.entries()) {
          root.makeRotationY(-p.a - PI/2).premultiply(p.tilt).setPosition(x + p.x, site.y + p.y, z + p.z)
          perform(i,beat,seconds,0,p.resident.alarm,p.feet,0,false,eye)
        }
      }
      for (const { host, phase, perch, resident, feet } of climbs) {
        const origin = host?.p ?? perch.start
        const x = nearestImage(origin.x, eye.x, size), z = nearestImage(origin.z, eye.z, size)
        const d = Math.hypot(x - eye.x, z - eye.z, origin.y - eye.y)
        if (!faunaRange.value) continue
        if (host) {
          const { scale: s, yaw, y } = host.p
          composeTiltedMatrix(parent, x, y, z, yaw, s, s, s, host.tilt)
        } else {
          parent.makeTranslation(x - origin.x, 0, z - origin.z)
        }
        const t = seconds + phase
        const dart = .5 + .5 * Math.tanh(9 * sin(t * .67))
        base.lerpVectors(perch.start, perch.end, dart).applyMatrix4(parent)
        resident.root.position.copy(base)
        if (d > (small ? 18 : 33) || (frustum && !frustum.intersectsSphere(bounds.set(base, 1.3)))) continue
        forward.subVectors(perch.end, perch.start).transformDirection(parent)
        normal.copy(perch.normal).transformDirection(parent)
        right.crossVectors(normal, forward).normalize()
        normal.crossVectors(forward, right)
        const s = (host?.p.scale ?? 1) * .68
        root.makeBasis(forward, normal, right.negate()).scale(scale.setScalar(s)).setPosition(base)
        gaze.set(nearestImage(target.x, base.x, size), target.y, nearestImage(target.z, base.z, size)).sub(base)
        const turn = gaze.lengthSq() < 225 ? .83 * -gaze.normalize().dot(right) : .17 * sin(t)
        perform(Math.floor(phase)%roles.length,beat,t,turn,resident.alarm,feet,dart,true,eye)
      }
      batch.sync()
      footShadows()
    },
    dispose() {
      for (const off of stop) off()
      concert.dispose()
      wildlife.dispose()
      moss.dispose()
      toes.dispose()
      batch.dispose()
      palette.dispose()
      top.removeFromParent()
    },
  }
}
