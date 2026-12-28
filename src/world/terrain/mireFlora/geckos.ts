import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { faunaRange } from '../../../../shared/faunaParams'
import { geckoResident, geckoWildlife } from './geckoWildlife'
import * as T from 'three/webgpu'
import { GroundShade } from '../../creatures/groundShade'
import { FaunaBatch } from '../../creatures/worldFauna/batch'
import { geckoPalette, sculptGecko } from './geckoModel'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { GeckoConcert } from '../../../audio/GeckoBand'
import { isBelly, pulse, roles, type Pulse, type Role } from '../../../audio/geckoJam'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import { rng } from '../noise'
import type { WaterIn } from '../madeGround'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { LobeSite } from './lobeSites'
import type { Perch } from './flora'
import type { Plant, Water } from './sites'
import { createMoss, mossWave } from './geckoMoss'
import { dayNow } from '../../sky/dayCycle'
import { dryPath, fitWall, reefStands, reefSteps, type Circle } from './geckoSites'

const { sin, cos, PI } = Math
const tau = PI * 2
const up = new T.Vector3(0, 1, 0)
const colors = [0x21ffcf, 0xffac45, 0x86ff61, 0xc48aff, 0x43dbff, 0xfb8acc, 0xffdb79]
type Host = { p: Plant; tilt: T.Quaternion; tiers: { mesh: T.InstancedMesh }[] }

/** A curious climber stops at the end away from the visiting hull. */
export function climbProgress(current: number, dt: number, time: number, fromHull?: number, toHull?: number) {
  const target = fromHull !== undefined && toHull !== undefined
    ? (toHull > fromHull ? 1 : 0)
    : .5+.5*Math.tanh(9*sin(time*.67))
  // Close 95% of the gap in a quarter second, including when the visitor leaves.
  return T.MathUtils.damp(current, target, 12, dt)
}

export function performanceAt(beat: Pulse, role: Role, angle: number) {
  const hit = beat[role]
  return {
    throat: 1 + hit * (isBelly(role) ? .32 : .68),
    jaw: hit * (role === 'chirpLead' || role === 'snareClick' ? .112 : .052),
    hop: beat.bounce ** 2 * (role === 'dancer' ? .24 : .054),
    glow: .19 + 1.3 * beat.kick + .92 * beat.snareClick + beat.bass * (.5 + .5 * cos(beat.wave - angle)),
  }
}

/** Fit four contacts at each end of the path once, in the plant's unbent frame. */
function* plantFeet(perch: Perch, plant: T.Mesh) {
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
  const offsets: number[][] = []
  for (const s of [-1,1]) for (const e of [-1,1]) {
    const start = foot(perch.start,e,s)
    yield
    offsets.push([start,foot(perch.end,e,s)])
    yield
  }
  return offsets
}

export interface GeckoPlan {
  circles: Circle[]
  searchMs: number
  flowers?: readonly { x: number; z: number }[]
  drawn?: Water
}

export function createGeckos(scene: T.Scene, sampler: HeightSampler, items: Host[],
  prepared: GeckoPlan, water: Water,
  caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>, game?: Game) {
  const { size, seed } = sampler.data
  const { circles, searchMs, flowers, drawn } = prepared
  // Each moss mesh has a permanent index. Search and sound only visit occupied stages.
  const sites = circles.slice()
  const concert = new GeckoConcert(sites, size, dayNow)
  const stop = sites.flatMap(site => site.wall && caves
    ? [caves.watchInterior(site.wall.cave, rock => fitWall(site, rock, water))] : [])
  const random = rng(seed ^ 1388)
  const pathsByHost: { perch: Perch; host?: Host; site?: Circle; phase: number }[] = []
  for (const site of sites) if (site.wall) pathsByHost.push({ site, perch: site.wall, phase: random() * tau })
  const plant = new T.Matrix4(), start = new T.Vector3(), end = new T.Vector3()
  for (const host of items) {
    const paths = host.tiers[0].mesh.geometry.userData.perches as Perch[] | undefined
    if (!paths?.length || random() > .42) continue
    const perch = paths[Math.floor(random() * paths.length)], phase = random() * tau
    const { x,y,z,yaw,scale } = host.p
    composeTiltedMatrix(plant,x,y,z,yaw,scale,scale,scale,host.tilt)
    start.copy(perch.start).applyMatrix4(plant)
    end.copy(perch.end).applyMatrix4(plant)
    if (dryPath(start,end,water)) pathsByHost.push({ host, perch, phase })
  }
  const contacts = new Map<Perch,number[][]>()
  const climbs: (typeof pathsByHost[number] & {
    selected: boolean; rank: number; dart: number; matrix: T.Matrix4
    absent?: boolean; feet?: number[][]; resident: ReturnType<typeof geckoResident>
  })[] = []
  for (const c of pathsByHost) {
    const origin = c.host?.p ?? c.perch.start
    climbs.push({ ...c, selected:false, rank:0, dart:0, matrix:new T.Matrix4(), resident: geckoResident(origin.x, origin.y, origin.z, .68*(c.host?.p.scale ?? 1)) })
  }
  const candidates: typeof climbs = []
  const mobile = resolvedQualityProfile() === 'mobile'
  const palette = geckoPalette(mobile)
  const batch = new FaunaBatch(), top = new T.Group()
  top.name = 'Mire geckos'
  scene.add(top)
  // The same small cast wears each visible circle and the nearby climbing paths.
  const cast: ReturnType<typeof sculptGecko> extends Generator<unknown,infer Actor> ? Actor[] : never = []
  let under = sites[0]
  const ground = (x: number,z: number) => under?.ground(x,z) ?? 0
  // Match the final skeleton's 23 matrices in the covered shader warm-up.
  batch.standIn(top,palette.fur,palette.polished,!mobile,23,ground)
  const lightBank = palette.moss.ground(batch.groundMesh!)
  const meter = { longestMs: 0, totalMs: 0 }
  function* measured(work: Generator<SliceStep,void>) {
    try {
      for (;;) {
        const t = performance.now()
        const step = work.next()
        const ms = performance.now()-t
        meter.longestMs = Math.max(meter.longestMs,ms)
        meter.totalMs += ms
        if (step.done) return
        yield step.value
      }
    } finally { work.return() }
  }
  const bodies = new LateJob(measured((function* () {
    yield* palette.paintSteps()
    for (let i=0;i<(mobile ? 14 : 22);i++) {
      const actor = yield* batch.alikeSteps(sculptGecko, () => sculptGecko({mobile,palette,batch,random}))
      actor.root.userData.afloat = i >= roles.length
      actor.root.userData.voice = new T.Vector4()
      top.add(actor.root)
      cast.push(actor)
      yield
    }
    yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,ground)
    for (const mesh of top.children) {
      if (!(mesh instanceof T.SkinnedMesh)) continue
      const actor = cast.find(a => mesh.skeleton.bones.some(b => b.id === a.hips.id))
      if (actor) {
        mesh.userData.geckoVoice = actor.root.userData.voice
        mesh.userData.geckoRoot = actor.root.userData
      }
    }
  })()))
  function* fitFeet(c: typeof climbs[number]) {
    if (!c.host || c.feet) return
    if (!contacts.has(c.perch)) {
      const mesh = c.host.tiers[0].mesh
      contacts.set(c.perch,yield* plantFeet(c.perch,new T.Mesh(mesh.geometry,mesh.material)))
    }
    c.feet = contacts.get(c.perch)
  }
  const feet = new LateJob(measured((function* () {
    for (const c of climbs) yield* fitFeet(c)
  })()))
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
          .multiply(body.scale).applyQuaternion(body.quaternion).add(body.position)
        toes.lay(i*4+k,contact,0,0)
      }
    }
    toes.end()
  }
  const root = new T.Matrix4(), scale = new T.Vector3()
  const forward = new T.Vector3(), normal = new T.Vector3(), right = new T.Vector3()
  const base = new T.Vector3(), parent = new T.Matrix4(), gaze = new T.Vector3()
  const bounds = new T.Sphere(), accent = new T.Color()
  let shown: ReturnType<typeof concert.clock> | undefined
  let used = 0
  function faceVehicle(turn: number, visitor: typeof residents[number]['close']) {
    if (!visitor) return turn
    base.setFromMatrixPosition(root)
    gaze.set(nearestImage(visitor.x,base.x,size),visitor.y,nearestImage(visitor.z,base.z,size)).sub(base)
    return -.82*gaze.normalize().dot(right.setFromMatrixColumn(root,2).normalize())
  }
  function perform(i: number, beat: Pulse, time: number, turn: number, welcome: number,
    feet: number[][] | undefined, dart: number, solo: boolean, eye: Vec3Like, fade: number) {
    if (used >= cast.length) return
    const actor = cast[used++], body = actor.root
    body.visible = true
    body.userData.fade = fade
    body.userData.afloat = solo
    root.decompose(body.position, body.quaternion, body.scale)
    const d = Math.hypot(eye.x-body.position.x,eye.y-body.position.y,eye.z-body.position.z)/body.scale.x
    body.userData.level = d < (mobile ? 3.5 : 6) ? 0 : d < 10 ? 1 : 2
    const role = roles[i], hit = solo ? 0 : beat[role]
    const singer = !solo && isBelly(role)
    const fill = singer ? beat.belly[role] : 0
    body.userData.pressure = fill
    const tuck = singer ? .036 : 0
    // Grow the extra depth upwards around the lowest skin, .192 below the
    // joint in the rest mesh. This keeps the same clearance over the bank.
    const dome = .21*fill
    actor.belly.position.set(.225-tuck*.5,.058+.192*dome,0)
    actor.belly.scale.set(singer ? .92 : 1, singer ? 1.24+.26*fill+dome : 1, singer ? 1.34+.83*fill : 1)
    const action = performanceAt(beat,role,0)
    const sway = solo ? .22*sin(2*time) : beat.sway*(i%2 ? 1 : -1)
    const lift = solo ? 0 : singer ? .14*action.hop : action.hop
    const jump = Math.max(0,lift-.082)
    const lean = lift-jump+.077*sin(PI*welcome)+(singer ? .053+.064*fill : 0)
    actor.hips.position.set(-.29,.159+lean+jump,.042*sway)
    actor.chest.position.set(.43-tuck,.034+.034*hit,-.063*sway)
    actor.neck.rotation.set(.08*sway,turn+.22*sway,.12*hit+.26*welcome)
    actor.skull.rotation.z = .048*sway+.086*hit
    actor.sac.scale.setScalar((solo ? 1+.042*sin(time*3) : action.throat)+.43*welcome)
    actor.jaw.rotation.z = solo ? 0 : -action.jaw*2.25
    accent.setHex(colors[i])
    body.userData.voice.set(accent.r,accent.g,accent.b,hit)
    for (let j=0;j<actor.tail.length;j++) actor.tail[j].rotation.y = .19*sway+.09*sin((solo ? time*4 : time*PI/(4*beat.step))-j*.62)
    for (let k=0;k<actor.legs.length;k++) {
      const leg = actor.legs[k], {side,end} = leg
      const pair = feet?.[k]
      const floor = pair ? pair[0]+(pair[1]-pair[0])*dart : 0
      const tap = solo ? .042*4*dart*(1-dart)*Math.max(0,sin(time*34)*side*end)
        : singer ? 0 : .071*Math.max(0,sway*side*end)**3
      // Counter the exact hip/chest offsets at the wrist, leaving only the intended step.
      const dy = floor+tap-lean-(end > 0 ? .034*hit : 0)
      const dz = (end > 0 ? .021 : -.042)*sway
      // Spread the elbows around the pouch without sliding the planted pads.
      const spread = side*.105*fill
      leg.elbow.position.set(-end*.105+(end>0?tuck:0),-.023+dy*.4,side*.161+dz*.5+spread)
      leg.foot.position.set(end*.18,-.092+dy*.6,side*.025+dz*.5-spread)
    }
  }

  // Keep the cushions fixed on the sampled ground as a wave travels around them.
  const moss = createMoss(scene, circles, random, mobile, palette.moss.night)
  const band = new LateJob(measured(moss.plant()))
  // One shared time budget for the work left after the cover.
  const remaining = new LateJob((function* () {
    yield* bodies.steps()
    yield* feet.steps()
    yield* band.steps()
  })())
  const stages = circles.map((site, index) => {
    const origin = { x: site.x, z: site.z }
    const floor = (x: number, z: number) => site.ground(site.x + x, site.z + z) - site.y
    const pads = moss.pads[index]
    const players = roles.map((role, i) => {
      const a = tau * i / roles.length, x = 1.48 * sin(a), z = -1.48 * cos(a)
      const size = role === 'low' ? 1.22 : role === 'middle' ? 1.04 : role === 'high' ? .84 : .94
      const y = site.kind === 'reef' ? sampler.heightAt(site.x+x,site.z+z) : site.y+floor(x,z)
      const resident = geckoResident(site.x+x,y,site.z+z,size)
      resident.root.rotation.y = -a - PI/2
      return { x,y:y-site.y,z,a,role,resident,tilt:new T.Matrix4(),feet:[] as number[][],size }
    })
    // The map mark and shields keep their shared positions. Only the visible
    // pose follows the finer ground triangles that arrive as the camera nears.
    function seat() {
      for (const p of players) {
        const {x,z,a,size} = p
        const n = new T.Vector3(floor(x - .5, z) - floor(x + .5, z), 1,
          floor(x, z - .5) - floor(x, z + .5)).normalize()
        p.y = floor(x,z)
        p.tilt.makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(up,n))
        const frame = new T.Matrix4().makeRotationY(-a-PI/2).premultiply(p.tilt)
        p.feet = [-1,1].flatMap(s => [-1,1].map(e => {
          const foot = new T.Vector3(e > 0 ? .24 : -.39,0,s*.39).multiplyScalar(size).applyMatrix4(frame)
          // The wrist travels along the surface normal, so project the vertical gap.
          const h = (floor(x+foot.x,z+foot.z)-p.y-foot.y)*n.y/size
          return [h,h]
        }))
      }
    }
    seat()
    function followGround(distance: number) {
      const gap = distance < 20 ? .02 : .1
      if (site.kind !== 'reef' || !players.some(p => Math.abs(floor(p.x,p.z)-p.y) > gap)) return
      seat()
      moss.seat(index)
    }
    function take(place: Circle | undefined, now: HeightSampler) {
      pads.visible = false
      for (const p of players) {
        p.resident.present = !!place
        p.resident.root.visible = false
        if (place) {
          const x = place.x+p.x, z = place.z+p.z
          p.resident.root.position.set(x,now.heightAt(x,z),z)
        }
      }
      if (!place) return
      const changed = site.x !== place.x || site.y !== place.y || site.z !== place.z
      Object.assign(site,place)
      if (changed || players.some(p => Math.abs(floor(p.x,p.z)-p.y) > .001)) {
        seat()
        if (moss.pools[index].length) moss.seat(index)
      }
    }
    return { site, origin, take, pads, players, pools: moss.pools[index], followGround }
  })
  const residents = [...stages.flatMap(s => s.players.map(p => p.resident)), ...climbs.map(c => c.resident)]
  const wildlife = geckoWildlife(game,residents,sites,size,resolvedQualityProfile() === 'mobile')
  let moving: LateJob | undefined
  function moveBands(hosts: Host[], now: HeightSampler, level: WaterIn, lobes: readonly LobeSite[]) {
    const surface = (x: number, z: number) => level(x,z,now.data)
    const ground = drawn ?? ((x: number, z: number) => now.heightAt(x,z))
    const lost: typeof stages = []
    sites.length = 0
    for (const stage of stages) {
      const {site,origin:{x,z}} = stage
      if (site.kind === 'reef') {
        if (!reefStands(now,level,x,z)) {
          stage.take(undefined,now)
          lost.push(stage)
          continue
        }
        stage.take({kind:'reef',x,y:now.heightAt(x,z),z,ground},now)
      }
      sites.push(site)
    }
    if (!lost.length) return
    moving = new LateJob((function* () {
      const plan = yield* reefSteps(now,surface,hosts.map(h => h.p),lobes,flowers ?? [],ground,sites.slice(),lost.length)
      const kept = sites.length
      lost.forEach((stage,i) => {
        const place = plan[kept+i]
        if (!place) return
        stage.take(place,now)
        sites.push(stage.site)
      })
    })())
    if (game?.worldInView) void moving.sliced()
    else moving.now()
  }
  return {
    sites, stages, climbs, concert, searchMs, cast, batch, footShadows, meter,
    // The plant layer detaches the old hosts before passing the new shore.
    reseat(hosts: Host[], after?: { sampler: HeightSampler; level: WaterIn; lobes: readonly LobeSite[] }) {
      moving?.drop()
      if (after) moveBands(hosts,after.sampler,after.level,after.lobes)
      for (const climb of climbs) {
        if (!climb.host) continue
        const { x, z } = climb.host.p
        const standing = hosts.find(h => h.p.x === x && h.p.z === z)
        climb.absent = !standing
        climb.resident.present = !!standing
        if (standing) climb.host = standing
      }
    },
    get ready() { return remaining.done || (bodies.done && band.done && feet.done) },
    finish() { remaining.now() },
    async cover(eye: Vec3Like, yieldFrame: (label: string) => Promise<void>) {
      const nearby = (p: Vec3Like) => wrapDistance(p.x,p.z,eye.x,eye.z,size) < 100
      const atBand = sites.some(nearby)
      const local = climbs.filter(c => nearby(c.host?.p ?? c.perch.start))
      if (atBand || local.length) await bodies.covered(yieldFrame,'Mire geckos',4)
      if (atBand) {
        await band.covered(yieldFrame,'Gecko band',4)
        await concert.cover(eye,yieldFrame)
      }
      // Only the actual host shapes beside the arrival need their contact rays now.
      for (const c of local) {
        const fit = new LateJob(measured(fitFeet(c)))
        await fit.covered(yieldFrame,'Climbing geckos',4)
      }
    },
    *warm(matrix: T.Matrix4, _camera: T.Camera) {
      if (wildlife.fields) yield* wildlife.fields.warm()
      yield moss.warm(matrix)
      yield* batch.warmMeshes(_camera)
      yield toes.mesh
    },
    update(dt: number, eye: Vec3Like, small: boolean, target = eye, frustum?: T.Frustum) {
      if (!remaining.done && game?.worldInView) void remaining.sliced(2)
      if (!bodies.done || !cast.length) return
      used = 0
      for (const actor of cast) actor.root.visible = false
      if (!shown || !game?.isPaused) shown = concert.clock()
      const { seconds, cheering } = shown
      if (!game?.isPaused) wildlife.approach(dt)
      // Mobile Medium already scales animal range by .6. Do not shorten it twice.
      const reach = band.done ? (mobile ? 78 : 69)*faunaRange.value : 0
      let nearest = reach, stage: typeof stages[number] | undefined
      for (const item of stages) {
        const {site,pads} = item
        pads.visible = false
        if (!item.players[0].resident.present) continue
        const x = nearestImage(site.x,eye.x,size), z = nearestImage(site.z,eye.z,size)
        const distance = Math.hypot(x-eye.x,z-eye.z,site.y-eye.y)
        if (distance >= nearest || (frustum && !frustum.intersectsSphere(bounds.set(base.set(x,site.y,z),3.6)))) continue
        nearest = distance
        stage = item
        pads.position.set(x,site.y,z)
      }
      const beat = pulse(seconds, cheering)
      if (stage) {
        if (!game?.isPaused) stage.followGround(nearest)
        mossWave(beat, moss.wave.value)
        const {site,pads,players} = stage, {x,z} = pads.position
        const fade = 1-T.MathUtils.smoothstep(nearest,reach*.8,reach)
        under = site
        moss.detail(pads,nearest)
        pads.visible = true
        pads.userData.fade = fade
        for (const [i,p] of players.entries()) {
          root.makeRotationY(-p.a-PI/2).premultiply(p.tilt).scale(scale.setScalar(p.size)).setPosition(x+p.x,site.y+p.y,z+p.z)
          perform(i,beat,seconds,faceVehicle(0,p.resident.close),p.resident.welcome,p.feet,0,false,eye,fade)
        }
      }
      // Keep the band's slots separate from climbers so their contact shadows stay on the ground.
      used = roles.length
      const range = (mobile ? 30 : small ? 18 : 33)*faunaRange.value
      candidates.length = 0
      for (const c of climbs) {
        const {host,phase,perch,resident} = c
        if (c.absent || (host && !c.feet)) continue
        const origin = host?.p ?? perch.start
        const x = nearestImage(origin.x,eye.x,size), z = nearestImage(origin.z,eye.z,size)
        if (host) {
          const {scale:s,yaw,y} = host.p
          composeTiltedMatrix(parent,x,y,z,yaw,s,s,s,host.tilt)
        } else parent.makeTranslation(x-origin.x,0,z-origin.z)
        const v = resident.close
        if (!game?.isPaused) {
          if (v) {
            gaze.set(nearestImage(v.x,x,size),v.y,nearestImage(v.z,z,size))
            const start = base.copy(perch.start).applyMatrix4(parent).distanceToSquared(gaze)
            const end = base.copy(perch.end).applyMatrix4(parent).distanceToSquared(gaze)
            c.dart = climbProgress(c.dart,dt,seconds+phase,start,end)
          } else c.dart = climbProgress(c.dart,dt,seconds+phase)
        }
        base.lerpVectors(perch.start,perch.end,c.dart).applyMatrix4(parent)
        resident.root.position.copy(base)
        const d = Math.hypot(base.x-eye.x,base.y-eye.y,base.z-eye.z)
        const held = c.selected
        c.selected = false
        if (d>=range || (frustum && !frustum.intersectsSphere(bounds.set(base,1.3)))) continue
        c.rank = held ? d*.91 : d
        c.matrix.copy(parent)
        candidates.push(c)
      }
      candidates.sort((a,b) => a.rank-b.rank)
      for (const c of candidates) {
        if (used >= cast.length) break
        const {host,phase,perch,resident,feet,matrix} = c
        c.selected = true
        base.copy(resident.root.position)
        forward.subVectors(perch.end,perch.start).transformDirection(matrix)
        normal.copy(perch.normal).transformDirection(matrix)
        right.crossVectors(normal,forward).normalize()
        normal.crossVectors(forward,right)
        const s = (host?.p.scale ?? 1)*.68
        root.makeBasis(forward,normal,right.negate()).scale(scale.setScalar(s)).setPosition(base)
        gaze.set(nearestImage(target.x,base.x,size),target.y,nearestImage(target.z,base.z,size)).sub(base)
        const t = seconds+phase
        const turn = gaze.lengthSq()<225 ? -.83*gaze.normalize().dot(right) : .17*sin(t)
        const distance = Math.hypot(base.x-eye.x,base.y-eye.y,base.z-eye.z)
        const fade = 1-T.MathUtils.smoothstep(distance,range*.78,range)
        perform(Math.floor(phase)%roles.length,beat,t,faceVehicle(turn,resident.close),resident.welcome,feet,c.dart,true,eye,fade)
      }
      wildlife.contact(dt, seconds)
      batch.sync()
      lightBank(cast.length,stage,moss.centres,moss.wave.value)
      footShadows()
    },
    dispose() {
      moving?.drop()
      remaining.drop()
      bodies.drop()
      band.drop()
      feet.drop()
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
