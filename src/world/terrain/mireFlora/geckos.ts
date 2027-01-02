import { GreetingReply } from '../../creatures/greeting'
import { flashSwitches } from '../../../core/flashSwitches'
import { meetAnimal } from '../../meetLinks'
import type { Game, System } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { LOD_REFERENCE_FOV, lodFadeSeconds, lodViewFactor } from '../../lod/lodTransitions'
import { faunaRange } from '../../../../shared/faunaParams'
import { audienceAngle, audienceRadius, bandSeat, bandSize, coat, fanCount } from './geckoCompany'
import { neutral } from './geckoPoses'
import { danceTime, socialSteps } from './geckoDance'
import { crowdPlayers, invite, takeSolo } from './geckoCrowd'
import { MAX_CROWD, geckoResident, geckoWildlife } from './geckoWildlife'
import * as T from 'three/webgpu'
import { GroundShade } from '../../creatures/groundShade'
import { FaunaBatch } from '../../creatures/worldFauna/batch'
import { geckoPalette, sculptGecko } from './geckoModel'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { GeckoConcert } from '../../../audio/GeckoBand'
import { djTime, isBelly, pulse, roles, type Pulse, type Role } from '../../../audio/geckoJam'
import { composeTiltedMatrix } from '../astraFloraPhysics'
import { rng } from '../noise'
import type { HeightSampler, Vec3Like } from '../sampler'
import type { Perch } from './flora'
import type { Plant, Water } from './sites'
import { createMoss, mossWave } from './geckoMoss'
import { dayNow } from '../../sky/dayCycle'
import { dryPath, type Circle } from './geckoSites'

const { sin, cos, PI } = Math
const tau = PI * 2
const up = new T.Vector3(0, 1, 0)
const colors = [0x21ffcf, 0xffac45, 0x86ff61, 0xc48aff, 0x43dbff, 0xfb8acc, 0xffdb79]
/** A plant as it stands now: `tilt` is the wind's and the wheels' doing. */
type Item = { p: Plant; tilt: T.Quaternion; tiers: { mesh: T.InstancedMesh }[] }
/** A plant the world was made with. `gone` while the ground does not take it: whoever climbs it waits for it to come back. */
type Host = Item & { laid: Plant; gone: boolean }
const placeOf = (p: Plant) => p.kind + p.x + ',' + p.z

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

/**
 * The bands, their audiences and the climbers. They are dealt by the plants the world was made with, all of them, so a stroke
 * that takes one plant or one bank (#542) changes nobody else, for a player who joins later too. `water`: by that world.
 */
export function createGeckos(scene: T.Scene, sampler: HeightSampler, laid: readonly Pick<Host, 'laid' | 'tiers'>[],
  prepared: { circles: Circle[]; searchMs: number }, water: Water,
  caves?: Pick<import('../caves/Caverns').Caverns, 'watchInterior'>, game?: Game) {
  const { size, seed } = sampler.data
  const { circles, searchMs } = prepared
  const sites = circles
  const concert = new GeckoConcert(sites, size, dayNow)
  const cathedral = sites.find(site=>site.tidal)
  const hall = caves && game?.warmHiddenMeshes ? cathedral : undefined
  let venue: ReturnType<typeof import('./tidalVenue').createTidalVenue> | undefined
  let loading: Promise<void> | undefined, disposed = false, retryAfter = 0, visitingHall = false
  function prepareHall() {
    if (!hall || !game || !caves || performance.now()<retryAfter) return
    return loading ??= import('./tidalVenue').then(({createTidalVenue})=>{
      if (!disposed) venue=createTidalVenue(hall,game,caves,seed,socialSteps(),seats,size)
    }).catch(error=>{
      loading=undefined
      retryAfter=performance.now()+5000
      console.warn('Unable to prepare the tidal garden',error)
    })
  }
  const random = rng(seed ^ 1388)
  const hosts: Host[] = laid.map(h => ({ ...h, p: h.laid, tilt: new T.Quaternion(), gone: false }))
  const pathsByHost: { perch: Perch; host: Host; phase: number }[] = []
  const plant = new T.Matrix4(), start = new T.Vector3(), end = new T.Vector3()
  for (const host of hosts) {
    const paths = host.tiers[0].mesh.geometry.userData.perches as Perch[] | undefined
    if (!paths?.length || random() > .42) continue
    const perch = paths[Math.floor(random() * paths.length)], phase = random() * tau
    const { x,y,z,yaw,scale } = host.p
    composeTiltedMatrix(plant,x,y,z,yaw,scale,scale,scale,host.tilt)
    start.copy(perch.start).applyMatrix4(plant)
    end.copy(perch.end).applyMatrix4(plant)
    if (dryPath(start,end,water)) pathsByHost.push({ host, perch, phase })
  }
  // Every instance of a plant kind shares its local perches. Keep partial fits
  // with the shape too, so another plant can resume at the next ray.
  const contacts = new Map<Perch,number[][]>()
  const fitting = new Map<Perch,LateJob>()
  const approach = 100
  const climbs: (typeof pathsByHost[number] & {
    selected: boolean; rank: number; dart: number; reveal: number; matrix: T.Matrix4
    reply: GreetingReply
    readonly feet?: number[][]; resident: ReturnType<typeof geckoResident>
  })[] = []
  for (const c of pathsByHost) {
    const origin = c.host.p
    climbs.push({ ...c, selected:false, rank:0, dart:0, reveal:1, matrix:new T.Matrix4(),
      reply: new GreetingReply('gecko', climbs.length),
      get feet() { return contacts.get(c.perch) },
      resident: geckoResident(origin.x, origin.y, origin.z, .68*c.host.p.scale) })
  }
  const candidates: typeof climbs = []
  const mobile = resolvedQualityProfile() === 'mobile'
  const palette = geckoPalette(mobile)
  const batch = new FaunaBatch(), top = new T.Group()
  top.name = 'Mire geckos'
  scene.add(top)
  // The same small cast wears each visible circle and the nearby climbing paths.
  const cast: ReturnType<typeof sculptGecko> extends Generator<unknown,infer Actor> ? Actor[] : never = []
  // On upload WebGPU widens bone indices to 32 bits. With a shared coat
  // the next dancer would then need a different graph in plain sight.
  // Choose the final layout once per geometry, including the stand-in.
  function matchSkinLayout(mesh: T.Mesh) {
    if (game?.backend !== 'webgpu') return
    const slots = mesh.geometry.getAttribute('skinIndex')
    if (slots?.array instanceof Uint16Array) {
      mesh.geometry.setAttribute('skinIndex',new T.Uint32BufferAttribute(slots.array,slots.itemSize))
    }
  }
  let under = sites[0]
  const ground = (x: number,z: number) => under?.ground(x,z) ?? 0
  // Match the final skeleton's 24 matrices in both shader warm-ups.
  batch.standIn(top,palette.fur,palette.polished,!mobile,24,ground)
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
    for (let i=0;i<roles.length+fanCount(mobile);i++) {
      const actor = yield* batch.alikeSteps(sculptGecko, () => sculptGecko({mobile,palette,batch,random}))
      actor.root.userData.dye = new T.Vector3(1,1,1)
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
        matchSkinLayout(mesh)
        mesh.userData.geckoVoice = actor.root.userData.voice
        mesh.userData.geckoRoot = actor.root.userData
      }
    }
  })()))
  function fitFeet({host,perch}: typeof climbs[number]) {
    if (contacts.has(perch)) return
    let job = fitting.get(perch)
    if (!job) {
      const mesh = host.tiers[0].mesh
      job = new LateJob(measured((function* () {
        contacts.set(perch,yield* plantFeet(perch,new T.Mesh(mesh.geometry,mesh.material)))
        fitting.delete(perch)
      })()))
      fitting.set(perch,job)
    }
    return job
  }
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
  let used = 0, zoom = 1, roomBeat = 0
  function faceVehicle(turn: number, visitor: typeof residents[number]['close']) {
    if (!visitor) return turn
    base.setFromMatrixPosition(root)
    gaze.set(nearestImage(visitor.x,base.x,size),visitor.y,nearestImage(visitor.z,base.z,size)).sub(base)
    return -.82*gaze.normalize().dot(right.setFromMatrixColumn(root,2).normalize())
  }
  function perform(i: number, beat: Pulse, time: number, turn: number, welcome: number,
    feet: number[][] | undefined, dart: number, solo: boolean, eye: Vec3Like, fade: number, fan?: { sway:number; lift:number }) {
    if (used >= cast.length) return
    const actor = cast[used++], body = actor.root
    neutral(actor)
    actor.petal.scale.setScalar(.001)
    body.userData.dye.set(1,1,1)
    body.visible = true
    body.userData.fade = fade
    body.userData.afloat = solo
    root.decompose(body.position, body.quaternion, body.scale)
    const d = Math.hypot(eye.x-body.position.x,eye.y-body.position.y,eye.z-body.position.z)*zoom/body.scale.x
    body.userData.level = d < (mobile ? 3.5 : 6) ? 0 : d < 10 ? 1 : 2
    body.userData.iris = i
    const role = roles[i], hit = solo || fan ? 0 : beat[role]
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
    const sway = fan?.sway ?? (solo ? .22*sin(2*time) : beat.sway*(i%2 ? 1 : -1))
    const lift = fan?.lift ?? (solo ? 0 : singer ? .14*action.hop : action.hop)
    const jump = fan ? 0 : Math.max(0,lift-.082)
    const lean = lift-jump+.077*sin(PI*welcome)+(singer ? .053+.064*fill : 0)
    actor.hips.position.set(-.29,.159+lean+jump,.042*sway)
    actor.chest.position.set(.43-tuck,.034+.034*hit,-.063*sway)
    actor.neck.rotation.set(.08*sway,turn+.22*sway,.12*hit+.26*welcome)
    actor.skull.rotation.z = .048*sway+.086*hit
    actor.sac.scale.setScalar((solo ? 1+.042*sin(time*3) : action.throat)+.43*welcome)
    actor.jaw.rotation.z = solo || fan ? 0 : -action.jaw*2.25
    accent.setHex(colors[i])
    body.userData.voice.set(accent.r,accent.g,accent.b,hit)
    for (let j=0;j<actor.tail.length;j++) actor.tail[j].rotation.set(0,.19*sway+.09*sin((solo ? time*4 : roomBeat*PI)-j*.62),0)
    for (let k=0;k<actor.legs.length;k++) {
      const leg = actor.legs[k], {side,end} = leg
      const pair = feet?.[k]
      const floor = pair ? pair[0]+(pair[1]-pair[0])*dart : 0
      const tap = solo ? .042*4*dart*(1-dart)*Math.max(0,sin(time*34)*side*end)
        : singer || fan ? 0 : .071*Math.max(0,sway*side*end)**3
      // Counter the exact hip/chest offsets at the wrist, leaving only the intended step.
      const dy = floor+tap-lean-(end > 0 ? .034*hit : 0)
      const dz = (end > 0 ? .021 : -.042)*sway
      // Spread the elbows around the pouch without sliding the planted pads.
      const spread = side*.105*fill
      leg.elbow.position.set(-end*.105+(end>0?tuck:0),-.023+dy*.4,side*.161+dz*.5+spread)
      leg.foot.position.set(end*.18,-.092+dy*.6,side*.025+dz*.5-spread)
    }
    return actor
  }

  // Keep the cushions fixed on the sampled ground as a wave travels around them.
  const moss = createMoss(scene, sites, random, mobile, palette.moss.night)
  const band = new LateJob(measured(moss.plant()))
  // One shared time budget for the work left after the cover.
  const remaining = new LateJob((function* () {
    yield* bodies.steps()
    yield* band.steps()
  })())
  const crowd = crowdPlayers(moss,root)
  const stages = sites.map((site, index) => {
    const floor = (x: number, z: number) => site.ground(site.x + x, site.z + z) - site.y
    const pads = moss.pads[index]
    const players = roles.map((role, i) => {
      const {x,z,a} = bandSeat(i), size = bandSize(i)
      const y = site.kind === 'reef' ? sampler.heightAt(site.x+x,site.z+z) : site.y+floor(x,z)
      const resident = geckoResident(site.x+x,y,site.z+z,size)
      resident.root.rotation.y = -a - PI/2
      return { dye:coat(i), x,y:y-site.y,z,a,role,resident,tilt:new T.Matrix4(),feet:[] as number[][],size }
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
    const hanging = climbs.find(c=>wrapDistance(c.host.p.x,c.host.p.z,site.x,site.z,size)<5)
    const fans = site.tidal ? [] : invite(site,index,seed,mobile,moss,!!hanging)
    return { index, site, pads, players, fans, hanging, pools: moss.pools[index], followGround, reply: new GreetingReply('concert') }
  })
  // A moving dancer owns one shield, including while climbing onto the stage.
  // Seat the audience before a saved driver or Meet visitor arrives. Once
  // the show starts, retain their actual places when the camera turns away.
  const fans = fanCount(mobile)
  const dancers = cathedral ? Array.from({length:roles.length+fans},(_,i)=>{
    if (i<roles.length) return geckoResident(cathedral.x,cathedral.y,cathedral.z,.68)
    const {dirX,dirZ} = cathedral.tidal!
    const a = audienceAngle(i-roles.length,fans), r = audienceRadius(i)
    const x = cathedral.x-dirZ*r*sin(a)-dirX*r*cos(a), z = cathedral.z+dirX*r*sin(a)-dirZ*r*cos(a)
    return geckoResident(x,cathedral.ground(x,z),z,.68,cathedral)
  }) : []
  for (const resident of dancers) resident.gone=true
  // One shared shield pool and cooldown for both rigs and instanced dancers.
  // The hall has 58 floor and pillar seats plus one per ten roof samples.
  const seats = hall ? Array.from({length:MAX_CROWD},()=>{
    const r=geckoResident(hall.x,hall.y,hall.z)
    r.gone=true
    return r
  }) : []
  const residents = [...seats,...stages.flatMap(s => s.site.tidal ? dancers : [...s.players,...s.fans].map(p => p.resident)),
    ...climbs.map(c => c.resident)]
  let here: readonly Circle[] = sites
  /** Everybody whose bank or plant is gone waits out of sight, and nothing meets them. */
  function settle() {
    for (const s of stages) for (const { resident } of [...s.players,...s.fans]) resident.gone = !!s.site.gone
    for (const c of climbs) c.resident.gone = c.host.gone
    for (const r of residents) if (r.gone) { r.root.visible = false; r.close = undefined }
    // The guide asks for its places again only when the list is another one.
    const now = sites.filter(s => !s.gone)
    if (now.length !== here.length || now.some((s,i) => s !== here[i])) here = now
  }
  const wildlife = geckoWildlife(game,residents,sites,size,resolvedQualityProfile() === 'mobile')
  // A Meet visit opens on the band. Elsewhere write the hidden meshes under
  // cover and let the renderer finish them later if parallel linking is available.
  const deferred = !!game?.warmHiddenMeshes && meetAnimal(flashSwitches.meet) !== 'mire-gecko'
    && (game.backend !== 'webgl' || !!(game.renderer.backend as { parallel?: unknown }).parallel)
  let compiled = !deferred, arrival = compiled ? 1 : 0
  let cancelWarm: (() => void) | undefined
  function* bandMeshes(matrix: T.Matrix4, camera: T.Camera) {
    yield moss.warm(matrix)
    for (const mesh of batch.warmMeshes(camera)) {
      matchSkinLayout(mesh)
      yield mesh
    }
    yield toes.mesh
  }
  const bandRange = () => hall && faunaRange.value > 0 ? 124 : (mobile ? 78 : 69)*faunaRange.value
  const climbRange = () => (mobile ? 30 : 33)*faunaRange.value
  function untilShown(eye: Vec3Like) {
    let left = Infinity
    for (const p of here) left = Math.min(left,wrapDistance(eye.x,eye.z,p.x,p.z,size)-bandRange())
    for (const {host,resident} of climbs) if (!resident.gone) {
      left = Math.min(left,wrapDistance(eye.x,eye.z,host.p.x,host.p.z,size)-climbRange())
    }
    return Math.max(0,left)
  }
  const queueLateShaders: NonNullable<System['queueLateShaders']> = request => {
    if (!game || compiled || cancelWarm) return
    const matrix = new T.Matrix4().makeScale(.001,.001,.001)
    cancelWarm = request([...bandMeshes(matrix,game.camera)], () => { compiled = true }, untilShown)
  }
  // These discs belong to this grove. Fade their original vertex alpha,
  // leaving the shared animal shader and the cached footprints alone.
  const shades = [batch.groundMesh!, toes.mesh].map(mesh => {
    const colour = mesh.geometry.getAttribute('color')
    const alpha = Array.from({length:colour.count}, (_,i) => colour.getW(i))
    return { colour, alpha }
  })
  return {
    sites, stages, climbs, concert, searchMs, cast, batch, footShadows, meter, queueLateShaders,
    /** Where somebody plays now. */
    get here() { return here },
    /**
     * The plants as the ground now takes them, whenever they are planted again on the same world. The bands live on, for
     * building them afresh would draw their skins and moss for the first time in view. `settleBands` has said which stay.
     */
    seat(items: readonly Item[]) {
      const standing = new Map(items.map(item => [placeOf(item.p),item]))
      for (const host of hosts) {
        const item = standing.get(placeOf(host.laid))
        host.gone = !item
        if (item) { host.p = item.p; host.tilt = item.tilt }
      }
      settle()
    },
    get ready() { return compiled && bodies.done && band.done && (!visitingHall || !!venue?.ready) },
    finish() {
      remaining.now()
      for (const c of climbs) fitFeet(c)?.now()
    },
    async cover(eye: Vec3Like, yieldFrame: (label: string) => Promise<void>, visit=false) {
      const camera = game?.camera?.position ?? eye
      const distance = (p: Vec3Like) => Math.min(wrapDistance(p.x,p.z,eye.x,eye.z,size),
        wrapDistance(p.x,p.z,camera.x,camera.z,size))
      const nearby = (p: Vec3Like) => distance(p) <= Math.max(approach,bandRange())
      const atBand = here.some(nearby)
      visitingHall = !!hall && (visit || distance(hall) <= bandRange())
      if (hall && nearby(hall)) {
        await prepareHall()
        await venue?.cover(yieldFrame,visit)
      }
      const fromEye = (c: typeof climbs[number]) => distance(c.host.p)
      const local = climbs.filter(c => !c.resident.gone && fromEye(c) <= Math.max(approach,climbRange()))
        .sort((a,b) => fromEye(a)-fromEye(b))
      if (atBand || local.length) await bodies.covered(yieldFrame,'Mire geckos',4)
      if (atBand) {
        await band.covered(yieldFrame,'Gecko band',4)
        await concert.cover(eye,yieldFrame)
      }
      // Only the actual host shapes beside the arrival need their contact rays now.
      for (const c of local) await fitFeet(c)?.covered(yieldFrame,'Climbing geckos',4)
    },
    // A saved driver or the opening camera can see the hall. Its meshes
    // join the queue during CPU work, after the entry shader sweep.
    async finishCovered(turn: () => Promise<void>) {
      if (visitingHall) await venue?.cover(turn,true)
    },
    *warm(matrix: T.Matrix4, camera: T.Camera, driver?: Vec3Like) {
      // A saved car can be beside a band even when the opening camera is elsewhere.
      if (!compiled && !cancelWarm && (untilShown(camera.position) === 0 || (driver && untilShown(driver) === 0))) {
        compiled = true
        arrival = 1
      }
      if (wildlife.fields) yield* wildlife.fields.warm()
      if (compiled) yield* bandMeshes(matrix, camera)
      // The toe discs use the same ground shade as the rest of the wildlife.
      // Include their vertex layout with that shader during the covered draw.
      else yield toes.mesh
      if (venue) yield* venue.warm()
    },
    update(dt: number, eye: Vec3Like, small: boolean, target = eye, frustum?: T.Frustum) {
      if (!remaining.done && game?.worldInView) {
        if (!band.done && here.some(p => wrapDistance(eye.x,eye.z,p.x,p.z,size) < bandRange())) remaining.now()
        else if (!bodies.done && untilShown(eye) === 0) bodies.now()
        else if (game.landingSettled !== false) void remaining.sliced(2)
      }
      if (hall && !loading && game?.worldInView && wrapDistance(hall.x,hall.z,eye.x,eye.z,size)<175) void prepareHall()
      venue?.beforeFrame()
      if (!compiled) {
        wildlife.fields?.finishWarm()
        if (!cancelWarm && game?.worldInView) queueLateShaders(game.warmHiddenMeshes.bind(game))
        return
      }
      if (!bodies.done || !cast.length) return
      if (arrival < 1) {
        if (game?.isPaused || !(dt > 0)) return
        const seconds = lodFadeSeconds.value
        arrival = seconds > 0 ? Math.min(1,arrival+dt/seconds) : 1
        for (const {colour,alpha} of shades) {
          for (let i=0;i<alpha.length;i++) colour.setW(i,alpha[i]*arrival)
          colour.needsUpdate = true
        }
      }
      used = 0
      zoom = lodViewFactor(game?.camera?.fov ?? LOD_REFERENCE_FOV)
      for (const actor of cast) actor.root.visible = false
      if (!shown || !game?.isPaused) shown = concert.clock()
      const { seconds, cheering } = shown
      const music = djTime(seconds)
      roomBeat = music.beat
      if (!game?.isPaused && !dancers.length) wildlife.approach(dt)
      // Mobile Medium already scales animal range by .6. Do not shorten it twice.
      const reach = band.done ? bandRange() : 0
      let nearest = reach, stage: typeof stages[number] | undefined
      for (const item of stages) {
        if (!item) continue
        const {site,pads} = item
        pads.visible = false
        if (site.gone || (site.tidal && !venue?.ready)) continue
        const x = nearestImage(site.x,eye.x,size), z = nearestImage(site.z,eye.z,size)
        const distance = Math.hypot(x-eye.x,z-eye.z,site.y-eye.y)
        if (distance >= nearest || (frustum && !frustum.intersectsSphere(bounds.set(base.set(x,site.y,z),site.tidal ? 78 : 6)))) continue
        nearest = distance
        stage = item
        pads.position.set(x,site.y,z)
      }
      const beat = pulse(seconds, cheering)
      for (const resident of dancers) resident.gone=true
      if (stage?.site.tidal && venue) {
        const centre = stage.pads.position
        gaze.set(nearestImage(target.x,centre.x,size),target.y,nearestImage(target.z,centre.z,size))
        const fade = arrival*(1-T.MathUtils.smoothstep(nearest,reach*.8,reach))
        // Send a slow moving wash through the five existing pools beside
        // the feet, including in daylight when the cave screens the sun.
        const phase=(roomBeat%2)*PI
        stage.pads.userData.fade=fade
        moss.wave.value.set(.32,.26*cos(phase),.26*sin(phase))
        under = stage.site
        const still = {sway:0,lift:0}
        venue.play(game?.isPaused ? 0 : dt,centre,gaze,nearest*zoom,fade,music,beat,seconds,cast.length,
          ()=>concert.honk(),(i,local,airborne)=>{
            root.copy(local)
            const actor=perform(roles.indexOf('dancer'),beat,seconds,0,0,undefined,0,airborne,eye,fade,still)
            if (actor) {
              const resident=dancers[i]
              resident.gone=false
              resident.root.position.copy(actor.root.position)
              resident.root.quaternion.copy(actor.root.quaternion)
              const size=actor.root.scale.x
              resident.bounds.rx=resident.bounds.radius=1.09*size
              resident.bounds.ry=.64*size
              resident.bounds.rz=.72*size
              resident.bounds.offsetY=.24*size
            }
            return actor
          })
      } else if (stage) {
        if (!game?.isPaused) stage.followGround(nearest)
        mossWave(beat, moss.wave.value)
        const {site,pads,players} = stage, {x,z} = pads.position
        const fade = arrival*(1-T.MathUtils.smoothstep(nearest,reach*.8,reach))
        under = site
        moss.detail(pads,nearest)
        pads.visible = true
        pads.userData.fade = fade
        stage.reply.sample(seconds, site, size, seconds - concert.lastHorn < 4)
        if (stage.reply.began) concert.honk()
        const clock = danceTime(seconds,concert.lastHorn,stage.index)
        for (const [i,p] of players.entries()) {
          root.makeRotationY(-p.a-PI/2).premultiply(p.tilt).scale(scale.setScalar(p.size)).setPosition(x+p.x,site.y+p.y,z+p.z)
          const actor = perform(i,beat,seconds,faceVehicle(0,p.resident.close),p.resident.welcome,p.feet,0,false,eye,fade)
          if (actor) {
            actor.root.userData.dye.copy(p.dye)
            takeSolo(actor,i,clock)
          }
        }
        const local = 1-T.MathUtils.smoothstep(nearest, mobile ? 14 : 20,mobile ? 21 : 29)
        if (local>0) crowd.play(site,pads.position,stage.fans,
          (turn,feet,f,sway,lift)=>perform(roles.indexOf('dancer'),beat,seconds,turn,0,feet,0,false,eye,f,{sway,lift}),
          fade*local,clock,beat,stage.index,
          {x:nearestImage(target.x,x,size)-x,z:nearestImage(target.z,z,size)-z},game?.isPaused ? 0 : dt)
      }
      // Keep the band's slots separate from climbers so their contact shadows stay on the ground.
      used = Math.max(used,roles.length)
      const range = (mobile ? 30 : small ? 18 : 33)*faunaRange.value
      candidates.length = 0
      let next: typeof climbs[number] | undefined, closest = approach, urgent = false
      for (const c of climbs) {
        const {host,phase,perch,resident} = c
        if (resident.gone) {
          c.selected = false
          continue
        }
        const origin = host.p
        const x = nearestImage(origin.x,eye.x,size), z = nearestImage(origin.z,eye.z,size)
        const {scale:s,yaw,y} = host.p
        composeTiltedMatrix(parent,x,y,z,yaw,s,s,s,host.tilt)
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
        const visible = d < range && (!frustum || frustum.intersectsSphere(bounds.set(base,1.3)))
        // A jump can skip the approach. Keep moving on the room clock while
        // fitting the closest visible perch ahead of any offscreen work.
        if (!c.feet) {
          c.reveal = visible ? 0 : 1
          if (visible === urgent ? d < closest : visible) {
            next = c
            closest = d
            urgent = visible
          }
          continue
        }
        if (!visible) continue
        c.rank = c===stage?.hanging ? -1 : held ? d*.91 : d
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
        const s = host.p.scale*.68
        root.makeBasis(forward,normal,right.negate()).scale(scale.setScalar(s)).setPosition(base)
        gaze.set(nearestImage(target.x,base.x,size),target.y,nearestImage(target.z,base.z,size)).sub(base)
        const t = seconds+phase
        const turn = gaze.lengthSq()<225 ? -.83*gaze.normalize().dot(right) : .17*sin(t)
        const distance = Math.hypot(base.x-eye.x,base.y-eye.y,base.z-eye.z)
        if (c.reveal < 1 && !game?.isPaused) {
          const span = lodFadeSeconds.value
          c.reveal = span > 0 ? Math.min(1,c.reveal+dt/span) : 1
        }
        const fade = arrival*c.reveal*(1-T.MathUtils.smoothstep(distance,range*.78,range))
        const hello = c.reply.sample(seconds, base, size, !!resident.welcome || c.dart > 0 && c.dart < 1)
        perform(Math.floor(phase)%roles.length,beat,t,faceVehicle(turn,resident.close),Math.max(hello,resident.welcome),feet,c.dart,true,eye,fade)
      }
      if (next && (urgent || game?.landingSettled !== false)) {
        const until = performance.now()+2
        const job = fitFeet(next)
        if (job) for (const _ of job.steps()) if (performance.now() >= until) break
      }
      if (dancers.length && !game?.isPaused) wildlife.approach(dt)
      wildlife.contact(dt, seconds)
      batch.sync()
      lightBank(cast.length,stage,moss.centres,moss.wave.value,stage?.site.tidal ? venue?.colour : undefined)
      footShadows()
    },
    dispose() {
      disposed=true
      venue?.dispose()
      cancelWarm?.()
      remaining.drop()
      bodies.drop()
      band.drop()
      for (const job of fitting.values()) job.drop()
      fitting.clear()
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
