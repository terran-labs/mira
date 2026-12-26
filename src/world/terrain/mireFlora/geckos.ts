import type { Game } from '../../../core/Game'
import { resolvedQualityProfile } from '../../../core/quality'
import { faunaRange } from '../../../../shared/faunaParams'
import { geckoResident, geckoWildlife } from './geckoWildlife'
import * as T from 'three/webgpu'
import { attribute, mix, normalViewGeometry, positionGeometry, positionViewDirection, smoothstep, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { nearestImage } from '../../../../shared/wrap'
import { GeckoConcert } from '../../../audio/GeckoBand'
import { pulse, roles, type Pulse, type Role } from '../../../audio/geckoJam'
import { applyCurve } from '../../curve'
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
const backs = [0x038f72, 0x27a654, 0x087e89, 0x3154ae, 0x0fb28e]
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

/** One batch for all the moving parts, including the cushions. Bright instance
 * colours carry light in the cave without allocating a point light per singer. */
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
  const climbs = pathsByHost.map(c => {
    const origin = c.host?.p ?? c.perch.start
    return { ...c, resident: geckoResident(origin.x, origin.y, origin.z, .68*(c.host?.p.scale ?? 1)) }
  })
  const mat = new T.MeshBasicNodeMaterial()
  const n = normalViewGeometry
  const rim = n.dot(positionViewDirection).abs().oneMinus().max(0).pow(3)
  const light = n.dot(vec3(-.39, .76, .52)).mul(.46).add(.62)
  // An iris is painted on the eye itself. Two concentric shells intersect
  // in a sawtooth at this resolution, particularly on the phone.
  const tissue = attribute<'float'>('geckoTissue', 'float')
  const grain = fastNoise3(positionGeometry.mul(tissue.mul(10).add(4)))
  const fleck = smoothstep(.19, .42, grain)
  const mottled = vec3(light).mul(grain.mul(.65).add(.94))
    .add(vec3(.35, .51, .17).mul(fleck)).add(vec3(.12, .48, .57).mul(rim))
  const iris = mix(vec3(.7, 1, 1.3), vec3(.012, .021, .052), smoothstep(.48, .56, positionGeometry.z))
  mat.colorNode = mix(mix(vec3(light), mottled, tissue.clamp(0, 1)), iris.add(rim.mul(.19)), smoothstep(2, 3, tissue))
  applyCurve(mat, 'instance')
  const mesh = new T.InstancedMesh(new T.SphereGeometry(1, 12, 8), mat, 2048)
  const tissueData = new T.InstancedBufferAttribute(new Float32Array(mesh.instanceMatrix.count), 1)
  tissueData.setUsage(T.StreamDrawUsage)
  mesh.geometry.setAttribute('geckoTissue', tissueData)
  mesh.name = 'Mire geckos and luminous moss'
  mesh.frustumCulled = mesh.visible = false
  mesh.count = 0
  mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
  const color = new T.Color()
  mesh.setColorAt(0, color)
  mesh.instanceColor!.setUsage(T.StreamDrawUsage)
  scene.add(mesh)
  // Quality switches can precompile while the real band is still on screen.
  const warm = new T.InstancedMesh(mesh.geometry, mat, 1)
  warm.name = 'Mire gecko warm-up'
  warm.frustumCulled = warm.visible = false
  warm.instanceMatrix.setUsage(T.StreamDrawUsage)
  warm.setColorAt(0, color)
  warm.instanceColor!.setUsage(T.StreamDrawUsage)
  scene.add(warm)

  const root = new T.Matrix4(), local = new T.Matrix4(), head = new T.Matrix4(), m = new T.Matrix4()
  const pos = new T.Vector3(), scale = new T.Vector3(), q = new T.Quaternion(), angles = new T.Euler()
  const axis = new T.Vector3(), forward = new T.Vector3(), normal = new T.Vector3(), right = new T.Vector3()
  const base = new T.Vector3(), parent = new T.Matrix4(), gaze = new T.Vector3()
  const bounds = new T.Sphere()
  let frame = root
  function bulb(x: number, y: number, z: number, rx: number, ry: number, rz: number, hex: number, gain = 1, pitch = 0, yaw = 0, part = 0) {
    q.setFromEuler(angles.set(pitch, yaw, 0, 'YXZ'))
    local.compose(pos.set(x, y, z), q, scale.set(rx, ry, rz))
    mesh.setMatrixAt(mesh.count, m.multiplyMatrices(frame, local))
    tissueData.setX(mesh.count, part)
    mesh.setColorAt(mesh.count++, color.setHex(hex).multiplyScalar(gain))
  }
  function limb(x: number, y: number, z: number, a: number, b: number, c: number, r: number, hex: number) {
    axis.set(a - x, b - y, c - z)
    const length = axis.length()
    q.setFromUnitVectors(up, axis.normalize())
    local.compose(pos.set((x+a)/2, (y+b)/2, (z+c)/2), q, scale.set(r, length * .56 + r * .48, r))
    mesh.setMatrixAt(mesh.count, m.multiplyMatrices(frame, local))
    tissueData.setX(mesh.count, 1)
    mesh.setColorAt(mesh.count++, color.setHex(hex))
  }
  function gecko(i: number, beat: Pulse, time: number, turn: number, solo = false, detail = true) {
    const role = roles[i], back = backs[i], accent = colors[i]
    const { throat, jaw, hop } = performanceAt(beat, role, 0)
    const sway = solo ? .28 * sin(time * 2) : beat.sway * (i % 2 ? 1 : -1)
    const bob = solo ? .014 * sin(3 * time) : hop
    const hip = .068 * sway
    frame = root
    bulb(hip, .205 + bob, -.08, .237, .17, .467, back, 1, 0, -hip * 2, 1)
    bulb(hip, .155 + bob, .025, .212, .104, .4, 0xafffbb)
    // Bands break up the outline as the tail curls back toward the hip.
    let x = hip, y = .198 + bob, z = -.38
    for (let j = 0; j < 13; j++) {
      const u = j / 13, angle = 4.3 * u * u + .44 * sway * sin(PI * u)
      const a = x + .096 * sin(angle), b = .183 + bob + .2 * u ** 3, c = z - .096 * cos(angle)
      limb(x, y, z, a, b, c, .133 - .115 * u, j % 4 === 2 ? accent : back)
      x = a; y = b; z = c
    }
    for (const side of [-1, 1]) {
      for (const front of [-1, 1]) {
        const toe = .035 + (solo ? 0 : .11 * Math.max(0, sway * side * front))
        const knee = -.05 + .145 * front, ankle = -.055 + .365 * front
        limb(hip, .19 + bob, knee, side * .335, .136 + bob, knee, .078, back)
        limb(side * .335, .136 + bob, knee, side * .372, toe, ankle, .054, back)
        for (let k = -1; k <= 1; k++) {
          const tx = side * (.452 + .048 * k), tz = ankle + front * (.096 - .069 * k)
          if (detail) limb(side * .372, toe, ankle, tx, toe, tz, .018, 0x65e19a)
          bulb(tx, toe, tz, .037, .019, .041, accent)
        }
      }
      if (detail) for (let j = 0; j < 7; j++) {
        const v = j / 6, radius = .018 + .016 * sin(j * 4 + i) ** 2
        bulb(hip + side * (.094 + .057 * sin(j * 2)), .335 + bob - .086 * (v * 2 - 1) ** 2,
          -.37 + .5 * v, radius, radius, radius * 1.3, j % 3 ? 0x4bffc5 : 0xffad3c)
      }
    }
    const lift = solo ? .02 * sin(time * 2.5) : .078 * beat[role]
    head.makeRotationY(turn + sway * .28).setPosition(0, .365 + bob + lift, .327).premultiply(root)
    frame = head
    const puff = solo ? 1 + .08 * sin(time * 3) : throat
    bulb(0, -.161, .139, .126 * puff, .112 * puff, .134 * puff, accent, solo ? .75 : .65 + 3.3 * beat[role])
    bulb(0, .058, .082, .326, .215, .292, back, 1, 0, 0, 1)
    bulb(0, -.023, .211, .273, .062, .212, 0x301740)
    bulb(0, -.06 - (solo ? 0 : jaw), .193, .263, .056, .208, 0xbbffbe, 1, solo ? 0 : jaw * 2)
    bulb(0, .046, .216, .29, .122, .216, back, 1, 0, 0, 1)
    for (const side of [-1, 1]) {
      const ex = side * .212
      bulb(ex, .146, .163, .147, .151, .144, back, 1, 0, 0, 1)
      bulb(ex, .148, .23, .134, .139, .136, accent, 1.17, -.12, .19 * side, 3)
      bulb(ex - .031, .211, .339, .029, .026, .023, 0xefffff, 2)
      bulb(ex + .036, .163, .358, .012, .011, .01, 0x8dfbff)
      bulb(side * .092, .094, .412, .018, .013, .014, 0x092324)
      bulb(side * .172, .036, .387, .023, .017, .012, 0xffb53f)
    }
    frame = root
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
      return { x, y, z, a, role, resident, tilt: new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(up, n)) }
    })
    return { site, pads, players }
  })
  const residents = [...stages.flatMap(s => s.players.map(p => p.resident)), ...climbs.map(c => c.resident)]
  const wildlife = geckoWildlife(game,residents,sites,size,resolvedQualityProfile() === 'mobile')
  return {
    sites, stages, climbs, concert, searchMs,
    *warm(matrix: T.Matrix4, _camera: T.Camera) {
      if (wildlife.fields) yield* wildlife.fields.warm()
      yield moss.warm(matrix)
      warm.setMatrixAt(0, matrix)
      warm.instanceMatrix.needsUpdate = true
      yield warm
    },
    update(dt: number, eye: Vec3Like, small: boolean, target = eye, frustum?: T.Frustum) {
      mesh.count = 0
      const clock = concert.clock()
      const { seconds, cheering } = clock
      wildlife.update(dt, seconds)
      const beat = pulse(seconds, cheering)
      mossWave(beat, moss.wave.value)
      for (const { site, pads, players } of stages) {
        pads.visible = false
        const x = nearestImage(site.x, eye.x, size), z = nearestImage(site.z, eye.z, size)
        const distance = Math.hypot(x - eye.x, z - eye.z, site.y - eye.y)
        if (!faunaRange.value || distance > (small ? 47 : 69) || mesh.count > 1150) continue
        if (frustum && !frustum.intersectsSphere(bounds.set(base.set(x, site.y, z), 3.6))) continue
        pads.position.set(x, site.y, z)
        pads.visible = true
        for (const [i, p] of players.entries()) {
          root.makeRotationY(-p.a).premultiply(p.tilt).setPosition(x + p.x, site.y + p.y, z + p.z)
          gecko(i, beat, seconds, 0, false, distance < 18)
        }
      }
      for (const { host, phase, perch, resident } of climbs) {
        if (mesh.count > 1940) break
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
        root.makeBasis(right, normal, forward).scale(scale.setScalar(s)).setPosition(base)
        gaze.set(nearestImage(target.x, base.x, size), target.y, nearestImage(target.z, base.z, size)).sub(base)
        const turn = gaze.lengthSq() < 225 ? .83 * gaze.normalize().dot(right) : .17 * sin(t)
        gecko(Math.floor(phase) % roles.length, beat, t, turn, true, d < 14)
      }
      mesh.visible = mesh.count > 0
      if (mesh.visible) {
        mesh.instanceMatrix.needsUpdate = true
        tissueData.needsUpdate = true
        mesh.instanceColor!.needsUpdate = true
      }
    },
    dispose() {
      for (const off of stop) off()
      concert.dispose()
      wildlife.dispose()
      moss.dispose()
      warm.removeFromParent()
      warm.dispose()
      mesh.removeFromParent()
      mesh.dispose()
      mesh.geometry.dispose()
      mat.dispose()
    },
  }
}
