import { Group, Vector3 } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { fixed } from '../../worldFauna/skin'
import { swimArm, swimBody, swimSpine, swimWave, type Fin } from '../../seaFauna/swimBody'
import { signed, unit } from './face'
import type { IceBuilder, IceModelBuild, WhalePose } from './types'

const cream = color(0xfffbeb), blue = color(0xbaccdc), slate = color(0x3c4a5a)
const mouth = color(0x534447), rim = color(0xb3ada3), pewter = color(0x798798)
const eyeX = 1.29, eyeY = -.035
const lipY = (x: number) => -.101 - .052*smooth(x,1.31,1.76)

// Put a row along the lip and, where there are enough vertices, three
// around the eye. The cheek, eyelids and lower lip move with the skull.
function latitude(angle: number, around: number, x: number, y: number, h: number) {
  if (x <= 1) return angle
  const sign = angle > Math.PI ? -1 : 1
  const a = sign < 0 ? 2*Math.PI-angle : angle
  const i = Math.round(a*around/(2*Math.PI)), last = around/2
  const lip = Math.round(.36*around)
  const jaw = Math.acos(.76*signed((lipY(x)-y)/(.76*h)))
  let theta = i < lip ? i*jaw/lip : jaw+(Math.PI-jaw)*(i-lip)/(last-lip)
  if (around >= 20) {
    if (i > lip) {
      const lower = jaw+Math.min(.023/h,.45*(Math.PI-jaw))
      theta = lower+(Math.PI-lower)*(i-lip-1)/(last-lip-1)
    } else if (i < lip && x < 1.54) {
      const pupil = lip-2
      const centre = Math.acos(signed((eyeY-y)/h))
      const upper = centre-.029/h
      const row = i < pupil ? upper*i/(pupil-1) : i === pupil ? centre : centre+.027/h
      theta += (row-theta)*(1-smooth(x,1.39,1.54))
    }
  }
  return sign * (a+(theta-a)*smooth(x,1,1.22))
}

// Two shallow furrows follow the moving neck. Their spacing contracts
// on the inside of a turn while the outside rolls out over a longer arc.
function fold(x: number, y: number) {
  const crease = (centre: number) => 1-smooth(Math.abs(x-centre+.27*y*y),.002,.068)
  return crease(.782) + .56*crease(.968)
}

function sculptCheek(p: Vector3, top: number, side: number) {
  const {x,y} = p
  // A low dorsal ridge and the soft rolls on either side of the tail stock.
  if (x < .36) {
    const ridge = smooth(x,-1.62,-.68)*(1-smooth(x,-.68,.36))
    p.y += .035*ridge*smooth(top,.89,1)
    p.z += .013*side*ridge*smooth(Math.abs(side),.93,1)
    return
  }
  if (x < 1.08) {
    if (x > .61) p.z -= .009*side*fold(x,y)*smooth(Math.abs(side),.5,.94)
    return
  }
  const r = Math.hypot((x-eyeX)/.064,(y-eyeY)/.047)
  const roll = smooth(r,.24,.68)*(1-smooth(r,.68,1.33))
  const socket = .009*(1-smooth(r,.4,2.3))+.008*roll*(.6+.4*smooth(y,eyeY-.02,eyeY+.02))
  const gap = y-lipY(x)
  const lip = (.009*(1-smooth(Math.abs(gap+.026),0,.063))-.013*(1-smooth(Math.abs(gap),0,.018)))
    *smooth(x,1.305,1.405)*(1-smooth(x,1.69,1.76))
  p.z += side*(socket+lip)
}

export const buildBeluga: IceBuilder<WhalePose> = (ctx,scale = 1) => whale(ctx,scale)

// Both whales bend along one surface. The narwhal carries the weight of
// its tusk close to the chest. The beluga can turn further and raise its melon.
export function whale(ctx: Coat, scale: number, tusk?: (skull: Sculpt) => void): IceModelBuild<WhalePose> {
  const root = new Group()
  root.name = tusk ? 'Narwhal' : 'Beluga'
  root.scale.setScalar(scale)
  const end = tusk ? -2.335 : -2.12
  const body = swimSpine(root,[.99,.74,.44,-.17,-.79,-1.42,end],2)
  const head = body.spine[0], chest = body.spine[2]
  const eyes = joint(head,'eyes',eyeX-.99,eyeY)
  const melon = tusk ? undefined : joint(head,'melon',.319,.105)
  const snout = tusk ? .754 : .781
  const lips = joint(head,'lips',snout-.026,-.153)
  const nose = joint(lips,'nose',.026)
  const crown = tusk ? .365 : .344
  const vent = joint(head,'blowhole',.13,crown-.016)
  const warm = color(0xc6bba7)
  const phaseMark = tusk ? 2*Math.PI*ctx.random() : 0
  const drift = .034*Math.cos(phaseMark), shift = .09*Math.sin(phaseMark)
  const transverse = (y: number, z: number) => y-.22*Math.abs(z)+drift
  const coat: Paint = (p,top) => {
    const { x,y,z } = p
    let skin
    if (tusk) {
      // The head keeps a dark hood and the belly takes the beluga's cool reflected light.
      const belly = mix(cream,blue,.16+.37*smooth(-y,.047,.42))
      const v = transverse(y,z)
      const back = .81*smooth(v,-.3,.45)
      const hood = smooth(x,.42,1.36)*smooth(top,-.57,.23)
      const stock = (1-smooth(x,-2.4,-1.22))*smooth(top,-.63,.44)
      skin = mix(belly,slate,Math.max(back,.73*stock)*(1-hood)+.94*hood)
    } else {
      const patch = Math.cos(11*x + 1.6*Math.sin(16*z))*Math.sin(15*y + 13*z)
      skin = mix(cream,blue,.16+.37*smooth(-y,.047,.42)+.074*patch)
      const ridge = smooth(x,-1.61,-.78)*(1-smooth(x,-.78,.28))
      skin.lerp(pewter,.45*ridge*smooth(top,.91,1))
      if (x > .61 && x < 1.08) skin.lerp(warm,.34*fold(x,y))
      // Two weathered pale lines run back from the shoulder.
      const scar = (h: number) => 1-smooth(Math.abs(y-h-.18*x-.041*x*x),.003,.063)
      const length = smooth(x,-.84,-.58)*(1-smooth(x,.08,.34))
      skin.lerp(cream,.98*length*(scar(.19)+.74*scar(.32)))
    }
    if (x < 1.08) return skin
    const socket = Math.hypot((x-eyeX)/.062,(y-eyeY)/.042)
    const lid = (1-smooth(socket,.45,1.55))*(.53-.2*smooth(y,eyeY,eyeY+.05))
    const lip = smooth(x,1.31,1.393)*(1-smooth(Math.abs(y-lipY(x)),.001,.015))
    return mix(mix(skin,pewter,lid),mouth,.85*lip)
  }
  const edge: Paint = (_,top,side,t) => tusk ? mix(blue,slate,smooth(top,-.91,.42)+.21*side*side)
    : mix(cream,blue,.47*side*side + .39*t)
  // A small bank through the narwhal's flukes lets both tips show
  // past the stock, including between strokes seen from the ice.
  const bank = tusk ? .14 : 0
  const lobe = (s: number): Fin => ({
    from:1, to:4, angle:s*Math.PI/2, paint:edge,
    sections:[
      [end,0,s*.063,.11,.053],[end-.038,.002,s*.106,.174,.056],
      [end-.056,.007-s*bank*.086,s*.245,.198,.048],[end-(tusk ? .128:.066),.014-s*bank*.224,s*.392,.153,.036],
      [end-(tusk ? .208:.093),.017-s*bank*.338,s*.502,.10,.023],[end-(tusk ? .304:.143),.023-s*bank*.418,s*.586,.046,.009],
      [end-(tusk ? .349:.192),.029-s*bank*.45,s*.617,0,0],
    ],
  })
  const spread = tusk ? .76 : 1
  const paddles = sides.map(s => ({
    s,...swimArm(chest,.154,-.223,.387*s,-.184,-.101,s*.304*spread),
  }))
  const fins: Fin[] = paddles.map(({s,arm,tip}) => ({
    arm,tip,from:13,to:15,angle:s*.66*Math.PI,paint:edge,
    sections:[
      [.594,-.223,s*.4,.147,.071],[.519,-.298,s*(.387+.139*spread),.148,.062],
      [.41,-.324,s*(.387+.304*spread),.176,.058],[.316,-.309,s*(.387+.47*spread),.138,.045],
      [.255,tusk ? -.297 : -.283,s*(.387+.553*spread),tusk ? .097 : .081,.029],
      [tusk ? .24 : .215,tusk ? -.292 : -.267,s*(.387+.571*spread),0,0],
    ],
  }))
  // Specify the top and underside separately. A change in the slope
  // of the forehead should never put another bump in the lower jaw.
  const jaw = (x: number, top: number, bottom: number, width: number): [number,number,number,number] =>
    [x,(top+bottom)/2,(top-bottom)/2,width]
  const face: [number,number,number,number][] = tusk ? [
    jaw(1.224,.356,-.354,.341),jaw(1.265,.36,-.35,.334),jaw(eyeX,.361,-.347,.329),
    jaw(1.32,.355,-.343,.323),jaw(1.39,.34,-.333,.305),jaw(1.475,.284,-.318,.281),
    jaw(1.573,.181,-.293,.236),jaw(1.627,.099,-.271,.183),jaw(1.665,.03,-.248,.156),
    jaw(1.712,-.042,-.205,.113),jaw(1.736,-.108,-.178,.065),
  ] : [
    [1.224,.022,.356,.341],[1.265,.035,.36,.334],[eyeX,.043,.361,.329],
    [1.32,.049,.363,.323],[1.39,.056,.357,.305],[1.475,.046,.34,.281],
    [1.573,.008,.277,.236],[1.627,-.048,.194,.183],[1.665,-.105,.135,.156],
    [1.725,-.136,.094,.113],[1.761,-.152,.044,.065],
  ]
  swimBody(ctx,body,[
    [end-.089,0,.009,.011],[end-.067,0,.039,.047],[end,0,.067,.079],
    [end+.101,0,.092,.09],[end+.19,0,.106,.092],[-1.68,0,.177,.131],
    [-1.36,0,.229,.183],[-1.153,0,.277,.233],[-.941,0,.322,.289],[-.73,0,.373,.349],
    [-.53,0,.427,.405],[-.306,.01,.495,.469],[0,.012,.541,.517],
    [.392,0,.514,.499],[.595,0,.484,.478],[.78,0,.43,.424],[.875,0,tusk ? .403 : .397,.398],
    [.99,0,tusk ? .38 : .345,.369],[1.12,0,tusk ? .365 : .344,.35],
    ...face,[.99+snout,-.153,.009,.024],
  ],coat,[lobe(-1),lobe(1),...fins],{
    detail:[ctx.mobile ? [24,2,7] : [tusk ? 30 : 32,3,10], [20,1,7], [12,1,3]],
    latitude,contour:sculptCheek,
    farPaint:tusk ? (p,top)=>mix(cream,slate,smooth(top+.24*smooth(p.x,.48,1.32),-.38,.28)) : undefined,
    // Offset the two flanks continuously through the spine. Negative U
    // separates this coat from the unmarked ice animals sharing its draw.
    middleUV:!!tusk,
    nearUV:tusk ? (x,y,z)=>[x+.31*z+shift-5,transverse(y,z)] : undefined,
    flex:melon && {bone:melon,weight:(x,y)=>smooth(x,1.14,1.398)*smooth(y,.015,.273)},
  })
  if (tusk) {
    const skull = new Sculpt(ctx,head,'Spiral ivory',false,fixed(root,head))
    tusk(skull)
    skull.finish()
  }
  const glass = new Sculpt(ctx,eyes,'Whale eyes',true,fixed(root,eyes))
  const [,centre,radius,width] = face[2]
  const height = centre-eyeY
  const cheek = width*Math.sqrt(1-(height/radius)**2)
  for (const s of sides) glass.oval([0,0,s*(cheek+.006)],[.037,.025,.016],0x15212a,0,12)
  // The dark, wet middle sits below a pale upper fold. The far side
  // of this lens is buried so it vanishes into the cheek on a blink.
  const iris = color(0x694d37)
  glass.finish(false,g=>{
    const { position,normal,color } = g.attributes
    for (let i=0;i<position.count;i++) {
      const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
      const s = Math.sign(z), slope = height*cheek/(radius**2-height**2)
      const r = Math.hypot(x/.037,y/.025)
      const lid = smooth(r,.73,1)
      const shade = iris.clone().multiplyScalar(.15+.66*smooth(r,.28,.61))
      shade.lerp(tusk ? pewter : blue,lid*(.44+.37*smooth(y,0,.021)))
      shade.lerp(cream,.92*(1-smooth(Math.hypot(x-.009,y-.009),.002,.009)))
      color.setXYZ(i,shade.r,shade.g,shade.b)
      position.setZ(i,z+s*(-.2*x+slope*y))
      const nz = normal.getZ(i)*s
      normal.setXY(i,normal.getX(i)+.2*nz,normal.getY(i)-slope*nz)
    }
    g.normalizeNormals()
  })
  const ring = new Sculpt(ctx,lips,'Bubble lips',false,fixed(root,lips))
  ring.oval([0,0,0],[.018,.045,.059],rim,0,9)
  ring.oval([.009,0,0],[.012,.034,.046],mouth,0,8)
  ring.finish()
  const air = new Sculpt(ctx,vent,'Breathing slit',false,fixed(root,vent))
  // A shallow crescent in the crown. Both ends tuck under the skin.
  air.loft([
    [-.031,-.006,0,.005,.022],[-.015,.003,0,.009,.052],
    [.006,.002,0,.009,.061],[.021,-.002,0,.006,.046],[.027,-.007,0,.004,.014],
  ],slate,{rings:9,steps:1,grain:0})
  air.finish()
  return { root, model: {
    length:tusk ? 4.2 : 4, stand:0, nose, halfExtents:new Vector3(tusk ? 3.8 : 2.43,.59,1.06),
    pose(p) {
      const wave = unit(p.stroke), phase = p.strokePhase
      const turn = signed(p.bend), rise = signed(p.arch)
      const limit = tusk ? .38 : .698
      swimWave(body,phase,wave,turn,-limit*signed(p.headYaw/limit),.21*rise-limit*signed(p.headPitch/limit),-.52*rise)
      head.rotation.x = .45*signed(p.headRoll/.45)
      const blink = unit(p.blink)
      eyes.scale.set(1-.1*blink,1-.94*blink,1-.032*blink)
      // Lead the turn with the eyes. The two pupils slide opposite ways
      // along the cheeks and settle as the nose catches up.
      const glance = signed(p.headYaw/limit)
      eyes.rotation.y = -.03*glance*(1-.78*glance*glance)
      eyes.position.y = eyeY-.005*signed(p.headPitch/limit)
      if (melon) {
        const shape = signed(p.melon)
        melon.position.x = .319+.034*shape
        melon.scale.set(1+.068*shape,1+.20*shape,1-.034*shape)
      }
      const purse = unit(p.purse), breath = unit(p.blowhole)
      lips.position.x = snout-.026+.023*purse
      lips.scale.set(1+.54*purse,.12+.88*purse,1-.22*purse)
      vent.scale.x = .17+.83*breath
      vent.position.y = crown-.016+.013*breath
      for (const {s,arm,tip} of paddles) {
        const tuck = 1-unit(s < 0 ? p.flipperL : p.flipperR)
        arm.rotation.set(.52*tuck*s-.31*turn,-.76*tuck*s,0,'YXZ')
        const trim = wave*Math.sin(phase-1.1)
        tip.rotation.x = s*(.21*trim+.17*tuck)-.12*turn
      }
    },
  } }
}

// A visitor waits off the right cheek. The melon push is a facial
// expression. Nothing in front of the lips needs to touch the animal.
export function belugaMoment(kind: 'swim' | 'curious' | 'push', seconds: number, out: WhalePose) {
  const t = ((seconds % 8) + 8) % 8
  const pulse = (start: number, inAt: number, outAt: number, end: number) =>
    smooth(t,start,inAt)*(1-smooth(t,outAt,end))
  const look = kind === 'curious' ? pulse(.45,3,5,7.85) : 0
  const push = kind === 'push' ? pulse(1.95,3.95,4.32,6.77) : 0
  const glide = kind === 'swim' ? pulse(0,1.1,3.22,5.45) : 0
  out.strokePhase = t*Math.PI*.75
  out.stroke = .14+.78*glide
  out.bend = -.16*glide
  out.arch = .17*look+.08*push
  out.flipperL = .64-.37*glide+.12*look
  out.flipperR = .64-.26*glide-.18*look
  out.headYaw = .69*look+.14*push
  out.headPitch = -.19*look-.078*push
  out.headRoll = -.195*look
  out.blink = pulse(5.36,5.49,5.55,5.88)
  out.melon = push+.24*look-(kind === 'push' ? .69*pulse(.47,1.51,1.66,2.71) : 0)
  out.purse = kind === 'push' ? pulse(2.48,4.32,4.78,6.05) : 0
  out.blowhole = 0
}
