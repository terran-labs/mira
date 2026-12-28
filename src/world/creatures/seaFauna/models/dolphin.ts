import { drain } from '../../../../core/sliced'
import * as THREE from 'three/webgpu'
import { color, joint, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strokePhase, swimArm, swimBodySteps, swimSpine, type Fin } from '../swimBody'

const { sin, cos, PI, abs, exp } = Math
const { lerp, clamp } = THREE.MathUtils
const eyeX = .494, eyeY = -.011, radius = .018, inset = .0135
const axis = new THREE.Vector3(.227, -.19, 1).normalize()
const centre = new THREE.Vector3(eyeX, eyeY, .1175).addScaledVector(axis, -inset)
const bell = (x: number) => exp(-x * x)

export function dolphinJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root, [.43,.335,.24,.13,0,-.14,-.28,-.42,-.56,-.7,-.82,-.91,-1], 3)
  const chest = body.spine[3]
  const fin = (s: number) => swimArm(chest,.085,-.076,s*.136,-.09,-.06,s*.129)
  const skull = body.spine[0]
  const lids = joint(skull, 'Lids', eyeX - body.stations[0], eyeY)
  const eyes = [-1, 1].map(side => {
    const frame = joint(skull, side < 0 ? 'Eye' : 'Far eye', lids.position.x, eyeY, side * .1175)
    const outward = axis.clone()
    outward.z *= side
    const right = new THREE.Vector3(outward.z, 0, -outward.x).normalize()
    const up = new THREE.Vector3().crossVectors(outward, right)
    frame.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, outward))
    return { frame, side, iris: joint(frame, 'Iris', 0, 0, -inset) }
  })
  const aim = new THREE.Vector3()
  function look(seconds: number, offset: number, glance: number, visitor?: THREE.Vector3) {
    const blink = 1 - smooth(1 - cos(strokePhase(seconds, 1 / 6.7, offset)), .001, .014)
    let lift = 0
    for (const { frame, side, iris } of eyes) {
      let yaw = side * (.07 + .25 * glance), pitch = .05
      if (visitor) {
        frame.worldToLocal(aim.copy(visitor))
        aim.z += inset
        aim.normalize()
        const interest = smooth(aim.z, 0, .44) * clamp(abs(glance) / .3, 0, 1)
        yaw = lerp(yaw, clamp(Math.atan2(aim.x, aim.z), -.32, .32), interest)
        pitch = lerp(pitch, clamp(Math.asin(clamp(aim.y, -1, 1)), -.22, .29), interest)
        lift += pitch * interest
      }
      iris.rotation.set(-pitch, yaw, 0, 'YXZ')
      iris.position.z = -inset - .009 * blink
    }
    lids.position.y = eyeY + .004 * lift * (1 - blink)
    lids.scale.y = 1 - .84 * blink
  }
  return { ...body, left: fin(-1), right: fin(1), eyes, lids, look }
}

export type DolphinJoints = ReturnType<typeof dolphinJoints>
export type DolphinSkin = ReturnType<typeof dolphinSkin>

const ink = color(0x192e43), cape = color(0x364d65), silver = color(0x99b6c5), pearl = color(0xffefdd)

// A shallow smile in metres. The shrinking beak would pull a line drawn
// at a constant fraction of the section down where it meets the forehead.
const mouth = (x: number) => -.041 + .014 * (1 - smooth(x, .455, .707)) + .005 * smooth(x, .699, .843)
const opening = (dx: number) => .0083 * Math.max(.16, Math.max(0, 1 - (dx / .014) ** 2) ** .7)

function latitude(angle: number, around: number, x: number, y: number, height: number) {
  if (x <= .293) return angle
  const sign = angle > PI ? -1 : 1, theta = sign > 0 ? angle : 2 * PI - angle
  const row = Math.round(around * .37)
  const i = Math.round(theta * around / (2 * PI))
  const arc = (h: number) => Math.acos(clamp((h - y) / height, -.95, .95))
  const lip = arc(mouth(x))
  let target = i < row ? lip * i / row : lip + (PI - lip) * (i - row) / (around / 2 - row)
  if (around >= 20) {
    const dx = x - eyeX
    const edge = Math.min(.003 / height, .42 * Math.min(PI - lip, lip))
    if (i > row) target = lerp(lip + edge, PI, (i - row - 1) / (around / 2 - row - 1))
    if (i < row) {
      const h = opening(dx)
      const lids = [-h - .002, -h + .00085, h - .00085, h + .002]
      // An unpainted row above the lid keeps its shadow off the forehead.
      const outer = .015 + .0035 * bell(dx / .012)
      if (around >= 24) lids.push(outer)
      if (around >= 32) lids.push(outer + .007)
      const last = row - 1 - lids.length
      const brow = Math.acos(.24)
      const socket = i < last ? brow * i / (last - 1) :
        i === row - 1 ? lip - edge : arc(eyeY + lids[row - i - 2])
      const fan = i < last ? socket : lerp(brow, lip - edge, (i - last + 1) / (lids.length + 1))
      const cheek = lerp(fan, socket, 1 - smooth(abs(dx), .021, .106))
      target = lerp(cheek, (lip - edge) * i / (row - 1), smooth(x, .64, .774))
    }
  }
  return sign * lerp(theta, target, smooth(x, .293, .457))
}

function contour(p: THREE.Vector3, _top: number, side: number, level: number) {
  if (p.x < .4 || level === 2) return
  const dx = p.x - eyeX, dy = p.y - eyeY
  const distance = p.y - mouth(p.x)
  const lip = .0016 * bell((distance + .004) / .004) - .0008 * bell(distance / .0015)
  p.z += side * lip * smooth(p.x, .47, .53) * (1 - smooth(p.x, .61, .79))
  if (abs(dx) > .066 || abs(dy) > .04) return
  const edge = abs(dy) - opening(dx)
  const socket = .0031 * bell(dx / .034) * bell((dy - .003) / .018)
  const fold = .00045 * bell((edge - .005) / .002) * bell(dx / .022)
  // Continue the outer surface along its tangent. A flat continuation
  // would extend to the beak, leaving a step in the smile below the eye.
  const round = radius ** 2 - (p.x - centre.x) ** 2 - (p.y - centre.y) ** 2
  const cap = .009
  const globe = centre.z + (round > cap * cap ? Math.sqrt(round) : (round + cap * cap) / (2 * cap))
  const cheek = abs(p.z) + socket - fold
  const join = Math.max(0, .004 - abs(cheek - globe - .0021))
  const rim = Math.max(cheek, globe + .0021) + join * join / .016
  const tuck = (1 - smooth(abs(dx), .011, .015)) * (1 - smooth(edge, -.0009, .0017))
  p.z = Math.sign(side) * lerp(rim, globe - .002, tuck)
}

function spinner(mark: number): Paint {
  return (p, top) => {
    const x = p.x
    const back = .46 - (.37 + .06*mark)*Math.exp(-10*(x+.12)**2) + .19*smooth(-x,.35,1)
    const belly = -.54 + .13*smooth(-x,.3,1) + .13*smooth(x,.31,.66)
    const flank = mix(pearl,silver,smooth(top,belly-.23,belly+.29))
    const skin = mix(flank, cape, clamp(.5 + (top - back) * 1.52, 0, 1))
    const chin = mix(pearl,silver,smooth(top,-.88,-.28))
    const beak = mix(chin,cape,smooth(top,-.24,.47))
    const lip = bell((p.y - mouth(x)) / .00115) * smooth(x, .474, .502)
    const crease = smooth(top,.45,.91)*(1-smooth(Math.abs(x-.636),.003,.026))
    const dx = x - eyeX, dy = p.y - eyeY
    const gap = opening(dx)
    const socket = bell(dx / .03) * bell(dy / .012) * (1 - smooth(dy - gap, .0008, .007))
    const lid = bell((abs(dy) - gap) / .0018) * (1 - smooth(abs(dx), .01, .019))
    const stripe = .47 * bell((dy - .224 * dx) / .022) * smooth(x, .182, .252) * (1 - smooth(x, .392, .49))
    const mask = Math.max(.42 * socket + .35 * lid, stripe, lip, .3 * crease, .62 * smooth(x, .81, .846))
    const edge = dy + gap + .002
    const lower = .09 * bell(edge / .0017) * (1 - smooth(abs(dx), .009, .018))
    return mix(mix(skin,beak,smooth(x,.59,.68)),ink,mask).lerp(pearl, lower)
  }
}

const fin: Paint = (_, top, side, t) => mix(mix(silver, cape, smooth(top, -.95, .14)), ink,
  .7 * smooth(t, .4, 1) + .28 * Math.abs(side))

export function dolphinSkin(ctx: Coat, j: DolphinJoints) {
  return drain(dolphinSkinSteps(ctx, j))
}

export function* dolphinSkinSteps(ctx: Coat, j: DolphinJoints) {
  const fluke = (s: number): Fin => ({
    from: 1, to: 4, angle: s*Math.PI/2, paint: fin,
    sections: [
      [-.985,0,s*.025,.059,.024],[-1.01,.001,s*.061,.086,.023],
      [-1.029,.004,s*.128,.078,.018],[-1.055,.009,s*.197,.052,.013],
      [-1.099,.017,s*.248,.027,.007],[-1.14,.024,s*.272,0,0],
    ],
  })
  const pectoral = (s: number): Fin => ({
    from: 14, to: 17, angle: s*.67*Math.PI, paint: fin, ...(s < 0 ? j.left : j.right),
    sections: [
      [.215,-.076,s*.136,.075,.035],[.2,-.11,s*.184,.071,.026],
      [.157,-.137,s*.246,.061,.021],[.096,-.16,s*.301,.044,.015],
      [.032,-.176,s*.339,.024,.009],[-.013,-.178,s*.35,0,0],
    ],
  })
  const mark = Math.sin(275 * j.root.scale.x)
  const body = yield* swimBodySteps(ctx,j,[
    [-1.052,.001,.004,.006],[-1.042,0,.016,.021],[-1.016,0,.028,.031],
    [-.96,0,.036,.034],[-.919,0,.041,.032],[-.808,0,.061,.04],
    [-.674,.003,.08,.056],[-.56,.005,.099,.074],[-.45,.006,.118,.091],
    [-.33,.007,.138,.114],[-.207,.008,.157,.134],[-.115,.008,.168,.147],
    [-.013,.007,.176,.157],[.077,.006,.178,.16],[.14,.006,.176,.159],
    [.19,.008,.173,.156],[.244,.011,.168,.151],[.293,.014,.161,.146],
    [.356,.0155,.151,.139],[.424,.016,.1405,.1305],[.475,.0154,.131,.1221],
    [.481,.0153,.13,.121],[.488,.0152,.1286,.1196],[.494,.015,.1274,.1184],
    [.5,.0148,.1261,.1171],[.507,.0145,.1245,.1155],[.514,.0142,.1228,.1139],
    [.533,.013,.1177,.1091],[.557,.011,.11,.102],
    [.596,.001,.091,.084],[.619,-.012,.074,.07],[.636,-.026,.058,.056],
    [.651,-.035,.047,.046],[.677,-.039,.038,.036],[.738,-.04,.03,.028],
    [.795,-.039,.024,.022],[.829,-.037,.019,.017],[.842,-.036,.013,.011],[.848,-.036,.004,.004],
  ],spinner(mark),[
    fluke(-1),fluke(1),pectoral(-1),pectoral(1),
    { from: 10, to: 13, angle: 0,
      paint: (p,top) => mix(cape,ink,smooth(p.y,.19,.38)*(.82+.18*top)),
      sections: [
        [-.065,.17,0,.144,.045],[-.074,.198,0,.104,.032],
        [-.08,.238,0,.075,.023],[-.104,.289,0,.054,.017],
        [-.14,.339,0,.035,.012],[-.167,.367,0,.018,.007],[-.183,.375,0,0,0],
      ] },
  ], {
    latitude, contour,
    flex: { bone: j.lids, weight: (x,y) => (1 - smooth(abs(x - eyeX), .016, .028)) * (1 - smooth(abs(y - eyeY), .0104, .015)) },
    detail: [ctx.mobile ? [24,2,6] : [32,2,11], [24,1,7], [12,1,3]],
  })
  if (!ctx.batch) throw new Error('The spinner needs a body batch')
  for (const { iris } of j.eyes) {
    ctx.batch.add(iris, true, ctx.batch.worn ? [] : [
      cornea(ctx.mobile ? 16 : 32), cornea(12), cornea(6),
    ])
  }
  return { body, eyes: j.eyes[0].frame }
}

// A dark wet cap under the skin. Aim its pole at the guest while the
// lid and the rim of the socket stay on the head.
function cornea(n: number) {
  // Centre the innermost rings on the reflection so even the phone
  // gets a round point of light. The outer rings describe the pupil.
  const angles = n === 32 ? [0,.044,.077,.125,.345,.37,.42,.49,.58,.65,.72,.87,1.15,1.57]
    : n === 16 ? [0,.054,.12,.37,.44,.61,.72,.95,1.21,1.57]
    : n === 12 ? [0,.125,.37,.55,.74,1.36] : [0,.33,.68,1.37]
  const g = new THREE.SphereGeometry(radius, n, angles.length - 1, 0, 2 * PI, 0, PI / 2)
  const { position, normal, uv } = g.attributes
  const shades = new THREE.Float32BufferAttribute(new Float32Array(3 * position.count), 3)
  const pupil = color(0x030507), brown = color(0x492f1c), glint = color(0xdceff5)
  for (let i = 0; i < position.count; i++) {
    const angle = angles[Math.floor(i / (n+1))]
    const a = 2 * PI * (i % (n+1)) / n
    const spot = n >= 12 && angle <= .125 ? .144 : 0
    const x = -cos(a) * sin(angle) - spot, y = -sin(a) * sin(angle) + spot
    const z = spot ? Math.sqrt(1 - x*x - y*y) : cos(angle)
    normal.setXYZ(i, x, y, z)
    position.setXYZ(i, radius*x, radius*y, radius*z)
    uv.setXY(i, 0, 0)
    const gold = (.78 + .16 * sin(9 * a) + .06 * cos(13 * a)) * (.83 - .32 * y)
    const shade = mix(pupil, brown, smooth(angle, .36, .43) * (1 - smooth(angle, .6, .72)) * gold)
    // The outer glint ring shares long triangles with the pupil. End the
    // light here or even a faint glow will wash across the black centre.
    if (spot) shade.lerp(glint, .86 * bell(angle / .071) * (1 - smooth(angle, .077, .12)))
    shades.setXYZ(i, shade.r, shade.g, shade.b)
  }
  g.setAttribute('color', shades)
  return g
}
