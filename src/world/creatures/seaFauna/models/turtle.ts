import { drain } from '../../../../core/sliced'
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, atan, cos, cross, dFdx, dFdy, dot, faceDirection, float, floor, fract, fwidth, length,
  materialNormal, max, min, mix as blend, normalize, positionView, sign, sin, smoothstep,
  uv, vec2, vec3, vec4,
} from 'three/tsl'
import { Sculpt, color, joint, mix, sides, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'

import { strokePhase, swimArm, swimBodySteps, swimSpine, type Fin } from '../swimBody'
import { fixed } from '../../worldFauna/skin'
import { tintSeaSkin } from '../skin'

export function turtleJoints(root: THREE.Group, scale = 1) {
  root.scale.setScalar(scale)
  const body = swimSpine(root,[.55,.475,.395,0],3)
  const shell = body.spine[3]
  const fore = (s: number) => swimArm(shell,.295,-.054,s*.294,0,-.013,s*.252)
  const hind = (s: number) => swimArm(shell,-.37,-.049,s*.203,-.11,-.012,s*.115)
  const eyes = sides.map(side => {
    const frame = joint(body.spine[0], side < 0 ? 'Eye' : 'Far eye', .647 - body.stations[0], .004, side * .065)
    // Local +Z points out through the cheek, a little forward and up.
    frame.rotation.set(-.14, side > 0 ? .34 : Math.PI - .34, 0, 'YXZ')
    return { frame, iris: joint(frame, 'Iris') }
  })
  const aim = new THREE.Vector3()
  function look(t: number, phase: number, weight: number, visitor?: THREE.Vector3) {
    const blink = 1 - smooth(1 - Math.cos(strokePhase(t, 1 / 9.8, phase)), .0007, .008)
    for (const { frame, iris } of eyes) {
      let yaw = 0, pitch = 0
      if (visitor && weight > 0) {
        frame.worldToLocal(aim.copy(visitor)).normalize()
        // Let the neck take the broad turn. Keep the pupil inside the
        // amber ring even when the visitor passes the cheek.
        const interest = smooth(aim.z, 0, .48) * smooth(weight, 0, .38)
        yaw = THREE.MathUtils.clamp(Math.atan2(aim.x, aim.z), -.14, .14) * interest
        pitch = THREE.MathUtils.clamp(Math.asin(aim.y), -.11, .13) * interest
      }
      iris.rotation.set(-pitch, yaw, 0, 'YXZ')
      iris.position.z = -.017 * blink
      iris.scale.y = 1 - .8 * blink
    }
  }
  return { ...body, shell, foreL:fore(-1), foreR:fore(1), hindL:hind(-1), hindR:hind(1), eyes, look }
}

export type TurtleJoints = ReturnType<typeof turtleJoints>
export type TurtleSkin = ReturnType<typeof turtleSkin>

const straw = color(0xe5cf98), olive = color(0x515731), umber = color(0x3b271c)
const amber = color(0x8c5b2e), moss = color(0x536345), sand = color(0xb4945d)

// Linear-light ratios from the same patches of the patterned and plain
// coats in the side view. Bake the average into every level, then let the
// close pattern modulate it. Cream outlines count towards the average.
const shellMean = [1, .90, .81] as const, rimMean = [.90, .77, .64] as const
const foreMean = [1.20, 1.05, 1.06] as const, hindMean = [1.41, 1.15, 1.16] as const
const headMean = [1.59, 1.25, 1.26] as const
const average = (base: typeof moss, rgb: readonly [number,number,number]) =>
  base.clone().setRGB(base.r*rgb[0],base.g*rgb[1],base.b*rgb[2])

// The broad centres and narrow pale rims still read after individual
// scales disappear. Give the leading edge more cream than the trailing one.
function paddle(mean: readonly [number,number,number]): Paint {
  const base = average(moss,mean)
  return (_,top,forward) => {
    const light = smooth(Math.abs(forward),.76,1)*(.78+.22*forward)
    const skin = base.clone().multiplyScalar(.70+.98*light)
    return mix(straw,skin,smooth(top,-.86,-.05))
  }
}
const crown = average(moss,headMean)
const shellPaint: Paint = (p,top,side) => {
  if (top < -.15) return mix(straw,sand,Math.abs(side)**5)
  const flank = mix(olive,amber,.19+.42*side*side+.09*Math.cos(p.x*22))
  // Retain a continuous pale rim after the small scutes have faded.
  return mix(flank,sand,.74*(1-smooth(top,.055,.29)))
}

type Scalar = THREE.Node<'float'>

// One shallow seam shapes both the colour and the relief. Five vertebral
// scutes, four costals per side and eleven little marginal plates per side.
// x is distance from the tail, v follows the arc from the ridge to the rim.
function scutes(x: Scalar, v: Scalar, seed: Scalar, pixel: Scalar) {
  // The vertebrals widen in the middle of each plate. The three joins
  // between costals meet the middle of a vertebral and fan out to the rim.
  const row = x.mul(5).add(v.mul(v).mul(1.4).mul(sin(x.mul(Math.PI)))).toVar()
  const edge = v.sub(.137).add(cos(row.mul(Math.PI*2)).mul(.011)).toVar()
  const rim = v.sub(.408).add(abs(x.sub(.5)).pow(4).mul(1.35)).toVar()
  const central = edge.lessThan(0), margin = rim.greaterThan(0)
  const columns = margin.select(11,central.select(5,4)).toVar()
  const fan = smoothstep(.14,.41,v).oneMinus().mul(.21).mul(sin(x.mul(Math.PI*2)))
  const u = margin.select(x.mul(11),central.select(row,x.mul(4).sub(fan))).toVar()
  const across = fract(u).sub(.5).div(columns).toVar()
  const along = v.sub(margin.select(.466,central.select(0,.277))).toVar()
  const border = min(abs(edge),abs(rim))
  const gap = min(border,float(.5).sub(abs(fract(u).sub(.5))).div(columns)).toVar()
  const fade = smoothstep(.004,.031,pixel).oneMinus().mul(smoothstep(.48,.535,v).oneMinus()).toVar()
  // As a seam shrinks below a pixel preserve its coverage, so the
  // outer row does not turn into a black band at middle distance.
  const seam = smoothstep(.001,pixel.mul(.8).add(.003),gap).oneMinus()
    .mul(min(1,float(.006).div(pixel.add(.001))))
  const ridge = smoothstep(0,pixel.add(.005),gap).mul(smoothstep(.005,pixel.add(.012),gap).oneMinus())
  const delta = vec2(across,along)
  const radius = length(delta).toVar()
  const phase = floor(u).mul(1.79).add(seed.mul(.91)).add(columns)
  const angle = atan(along,across.add(.00001))
  const rays = angle.mul(11).add(phase).add(radius.mul(31)).toVar()
  const rayFade = smoothstep(pixel.mul(4),pixel.mul(11).add(.0001),radius)
  const gold = sin(rays).mul(.045).add(cos(rays.mul(2).add(phase)).mul(.015)).mul(rayFade)
  const sun = gold.add(.44).add(sin(phase).mul(.17))
  const plate = blend(vec3(.46,.44,.58),vec3(1.72,1.33,.8),sun)
  const edgeLight = smoothstep(.422,.492,v)
  const tint = blend(blend(plate,vec3(.28,.24,.20),seam),vec3(1.15,.93,.65),edgeLight)
  const mean = blend(vec3(...shellMean),vec3(...rimMean),smoothstep(.34,.44,v))
  return vec4(blend(vec3(1),tint.div(mean),fade),ridge.mul(fade).mul(.00057))
}

// Stagger the scales in rows. Bigger cells wrap the leading edge of the
// paddle. Its narrowing tip and the cheek take smaller ones.
function scales(x: Scalar, v: Scalar, pixel: Scalar) {
  const head = x.greaterThan(.46)
  const fore = x.greaterThan(0)
  const lead = fore.select(float(.42).sub(v.sub(.46).max(0).pow(2).mul(1.15)),float(-.30))
  const back = lead.sub(x).clamp(0,.26)
  const grid = head.select(x.sub(.53).mul(36),back.mul(13).add(back.mul(back).mul(49))).toVar()
  const row = floor(grid).toVar()
  const span = head.select(float(.027),float(.068).div(row.mul(.25).add(1)))
  const u = v.div(span).add(row.mul(.5)).toVar()
  const cell = abs(fract(vec2(grid,u)).sub(.5))
  const dist = max(cell.x,max(cell.y,cell.x.add(cell.y).mul(.62)))
  const gap = float(.5).sub(dist).mul(span)
  // Widen the filter, not the amount of cream. A wide filter without
  // this correction made the whole blade pale before the switch.
  const width = pixel.mul(.87).add(.0026)
  const seam = smoothstep(.0008,width,gap).oneMinus().mul(min(1,float(.006).div(width.add(.0008))))
  const patch = sin(row.mul(5.18).add(floor(u).mul(1.83))).mul(.14)
  const tint = blend(vec3(.42,.49,.51).add(patch),vec3(5.3,3.6,3.3),seam)
  const reach = head.select(smoothstep(.53,.57,x).mul(smoothstep(.673,.712,x).oneMinus())
    .mul(smoothstep(.12,.17,v).oneMinus()),smoothstep(.03,.104,v.sub(fore.select(.26,.13))))
  const mean = head.select(vec3(...headMean),fore.select(vec3(...foreMean),vec3(...hindMean)))
  const fade = smoothstep(1.7,3.6,span.div(pixel)).mul(reach)
  return vec4(blend(vec3(1),tint.div(mean),fade),0)
}

const painted = new WeakSet<Coat['palette']['fur']>()

export function turtleDetail(material: Coat['palette']['fur']) {
  if (painted.has(material)) return
  painted.add(material)
  // Only near and middle turtles write U below -4. Keep derivatives in
  // uniform flow for WebGPU and WebGL.
  const detail = Fn(() => {
    const st = uv(), footprint = fwidth(st).toVar()
    const pixel = max(footprint.x,footprint.y).max(.00001).toVar()
    const result = vec4(1,1,1,0).toVar()
    If(st.x.lessThan(-4),()=>{
      If(st.x.lessThan(-6),()=>{
        result.assign(scales(st.x.add(8),st.y,pixel))
      }).Else(()=>{
        const seed = floor(st.y.add(.2).mul(.5))
        result.assign(scutes(st.x.add(5.5).clamp(.001,.999),st.y.sub(seed.mul(2)),seed,pixel))
      })
    })
    return result
  })()
  tintSeaSkin(material, detail.rgb)
  // Surface gradient of the low scute lip, in metres. Chain onto any existing
  // dermal normalNode on seaSkin so monk seals and dolphins keep their skin relief (#1738).
  const priorNormal = (material.normalNode as THREE.Node<'vec3'> | null) ?? materialNormal
  material.normalNode = Fn(()=>{
    const base = vec3(priorNormal).toVar(), out = vec3(base).toVar()
    const dx = dFdx(detail.w).toVar(), dy = dFdy(detail.w).toVar()
    const sx = dFdx(positionView).toVar(), sy = dFdy(positionView).toVar()
    If(abs(dx).add(abs(dy)).greaterThan(1e-8),()=>{
      const a = cross(sy,base), b = cross(base,sx)
      const det = dot(sx,a).mul(faceDirection)
      const grad = a.mul(dx).add(b.mul(dy)).mul(sign(det))
      out.assign(normalize(base.mul(max(1e-10,abs(det))).sub(grad)))
    })
    return out
  })()
}

export function turtleSkin(ctx: Coat, j: TurtleJoints) {
  return drain(turtleSkinSteps(ctx, j))
}

export function* turtleSkinSteps(ctx: Coat, j: TurtleJoints) {
  turtleDetail(ctx.palette.fur)
  const seed = Math.floor(ctx.random()*8)
  const shell = new Sculpt(ctx, j.shell, 'Sunburst carapace and plastron')
  const nostrils = new Sculpt(ctx, j.root, 'Nostrils', true, fixed(j.root,j.spine[0]))
  shell.loft([
    [-.5,.012,0,.009,.023],[-.45,.014,0,.056,.14],[-.37,.025,0,.097,.225],
    [-.28,.036,0,.132,.289],[-.18,.043,0,.159,.345],[-.075,.047,0,.18,.384],
    [.035,.05,0,.19,.4],[.13,.047,0,.183,.395],[.23,.041,0,.159,.368],
    [.33,.03,0,.127,.314],[.42,.018,0,.078,.23],[.477,.012,0,.04,.13],[.50,.007,0,.009,.028],
  ], shellPaint, { grain:0, rings:36, nearRings:44, steps:3 })

  // Front and rear blades share their rim with the soft body beneath the
  // shell. Each fore blade sweeps through the water after its upper arm.
  const fore = (s: number): Fin => ({
    ...(s < 0 ? j.foreL : j.foreR), angle:s*Math.PI/2, from:8, to:11, spread:.43,
    sections:[
      [.284,-.05,s*.276,.092,.045],[.309,-.063,s*.36,.109,.048],
      [.315,-.071,s*.45,.107,.037],[.294,-.074,s*.55,.096,.032],
      [.278,-.07,s*.636,.113,.029],[.236,-.062,s*.73,.11,.025],
      [.18,-.052,s*.815,.09,.019],[.095,-.043,s*.909,.05,.011],
      [.035,-.037,s*.949,0,0],
    ],
    paint:paddle(foreMean),
  })
  const hind = (s: number): Fin => ({
    ...(s < 0 ? j.hindL : j.hindR), angle:s*Math.PI/2, from:3, to:5, spread:.42,
    sections:[
      [-.35,-.048,s*.16,.09,.033],[-.376,-.048,s*.217,.092,.037],
      [-.424,-.058,s*.278,.107,.037],[-.49,-.07,s*.348,.12,.032],
      [-.567,-.085,s*.414,.108,.023],[-.629,-.096,s*.452,.068,.015],
      [-.671,-.098,s*.467,0,0],
    ],
    paint:paddle(hindMean),
  })
  const body = yield* swimBodySteps(ctx,j,[
    [-.56,-.042,.003,.004],[-.484,-.036,.025,.026],[-.45,-.031,.035,.061],
    [-.424,-.032,.041,.1],[-.365,-.034,.056,.176],[-.288,-.04,.07,.239],
    [-.17,-.039,.081,.302],[.024,-.03,.094,.35],[.193,-.037,.086,.327],
    [.264,-.042,.081,.306],[.318,-.042,.076,.279],[.38,-.036,.072,.224],
    [.414,-.028,.074,.146],[.446,-.023,.078,.089],[.486,-.02,.074,.075],
    [.529,-.02,.068,.069],[.558,-.018,.078,.081],[.602,-.013,.084,.089],
    [.655,-.014,.077,.079],[.69,-.02,.059,.064],[.71,-.025,.041,.045],
    [.72,-.027,.017,.022],[.723,-.027,.005,.007],
  ],(p,top) => {
    const neck = mix(straw,olive,smooth(top,-.66,.52)*(.73+.07*Math.sin(105*p.x)))
    if (p.x < .52) return neck
    const mask = crown.clone().multiplyScalar(1.4-.77*smooth(top,-.28,.53))
    const pattern = mix(straw,mask,smooth(top,-.73,.04))
    const beak = smooth(p.x,.666,.701)*(1-smooth(p.y,-.054,.014))
    const mouth = smooth(p.x,.655,.683)*(1-smooth(Math.abs(top+.31),.04,.18))
    return mix(mix(neck,mix(pattern,straw,beak),smooth(p.x,.52,.56)),umber,mouth)
  },[fore(-1),fore(1),hind(-1),hind(1)],{
    middleUV:true,
    nearUV:(x,y,z)=>[x-8,x>.46 ? .075*Math.atan2(Math.abs(z),y+.02) : Math.abs(z)],
    detail:[ctx.mobile ? [20,2,9] : [24,2,13], [16,1,7], [8,1,3]],
  })
  for (const s of sides) nostrils.oval([.709,.003,s*.019],[.005,.003,.004],umber,0,6)
  nostrils.finish()
  for (const { iris } of j.eyes) {
    const globe = new Sculpt(ctx, iris, 'Turtle eye', true, fixed(j.root,iris))
    // A broad iris and a shallow cap leave a sliver of amber visible
    // even as the pupil turns away from a visitor beside the shoulder.
    const irisColour = color(0x94602c), pupil = color(0x09161b)
    globe.loft([
      [0,0,-.023,0], [0,0,-.013,.019,.0198], [0,0,0,.023,.024],
      [0,0,.009,.0218,.0227], [0,0,.016,.018,.019],
      [0,0,.019,.0122,.0127], [0,0,.0197,.0098,.0102],
      [0,0,.0207,.0048,.005], [0,0,.021,0],
    ], p => p.z > .0194 ? pupil : irisColour, {
      axis:[1,0,0], steps:1, rings:14, nearRings:20, grain:0,
    })
    globe.oval([-.005,.005,.0203],[.0027,.0027,.0015],0xdcefee,0,6,true)
    globe.finish()
  }
  const carapace = shell.finish(false,(geometry,level)=>{
    const { position,uv,color } = geometry.attributes
    // Loft supplies one turn around each ring. Fold it at the spine so
    // both sides share a pattern, with no discontinuity at the midline.
    for (let i=0;i<uv.count;i++) {
      const v = uv.getY(i)
      const arc = .34*Math.PI*2*Math.min(v,1-v)
      const rim = smooth(arc,.34,.44)
      const strength = 1-smooth(arc,.48,.535)
      for (let c = 0; c < 3; c++) {
        const mean = shellMean[c]+(rimMean[c]-shellMean[c])*rim
        color.setComponent(i,c,color.getComponent(i,c)*(1+(mean-1)*strength))
      }
      uv.setXY(i,level === 2 ? 0 : position.getX(i)-5,level === 2 ? 0 : arc+2*seed)
    }
  })
  return { body, shell:carapace, eyes:j.eyes[0].frame }
}
