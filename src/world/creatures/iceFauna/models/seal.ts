import { Group, Vector3 as V, Quaternion } from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { Sculpt, joint, sides, color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { fixed, strand, type Hold, type Shares } from '../../worldFauna/skin'
import { signed, unit } from './face'
import { SEAL_THROW, type IceBuilder, type SealPose } from './types'

const slate = color(0x303e50), grey = color(0x7b8a96), silver = color(0xdadcd3)
const lip = color(0x603942), velvet = color(0x223040)
const STAND = .348
const profile = [
  [-1.2,-.092,.036,.072],[-1.14,-.083,.107,.151],[-1.02,-.063,.169,.215],
  [-.84,-.037,.233,.269],[-.66,-.019,.307,.329],[-.47,-.004,.374,.387],
  [-.22,0,.416,.436],[.01,0,.43,.451],[.22,.003,.405,.427],[.39,.004,.359,.375],
  [.51,.009,.32,.329],[.61,.013,.28,.294],[.69,.02,.257,.256],
  // A shelf of blubber tucked under the chin. The upper line runs on into a small round skull.
  [.754,.018,.241,.239],[.802,.027,.214,.222],[.845,.043,.2,.211],
  [.91,.052,.2,.214],[.98,.058,.187,.193],[1.035,.054,.155,.165],
  [1.08,.047,.114,.135],[1.134,.035,.089,.12],[1.171,.024,.068,.101],
  [1.19,.022,.049,.074],[1.197,.022,.031,.038],
]

const hideColour: Paint = p => {
  const {x,y,z} = p
  // A broad contact patch that still curves across the ribs when she rolls over.
  const weight = smooth(x,-1,-.54)*(1-smooth(x,.36,.69))*smooth(-y,.06,.27)
  p.z *= 1 + .12*weight
  const depth = -y + .031*weight - STAND + .42*z*z + .12*x*x
  p.y += weight*(.5*(depth + Math.sqrt(depth*depth + .0016)) - .031)
  const chin = smooth(-y,0,.12)
  const fold = chin*Math.exp(-(((x-.806-.42*y)/.038)**2))
  const brow = smooth(y,.01,.19)*Math.exp(-(((x-.805)/.078)**2))
  p.y += .033*fold + .017*brow
  p.z *= 1 + .052*brow
  // Shape both whisker pads in the cheek itself, parting them below the nose.
  const pad = smooth(x,1.04,1.16)*(1-smooth(y,.015,.084))
  p.z *= 1+.09*pad
  p.y -= pad*(.012 + .018*smooth(-y,0,.04))*smooth(Math.abs(z),0,.047)
  const belly = smooth(-y,-.02,.27)
  const coat = mix(grey,slate,smooth(y,-.04,.25))
  const cheek = smooth(x,.77,1.14)*(1-smooth(y,.004,.18))
  const orbit = Math.exp(-(((x-1.024)/.068)**2 + ((y-.085)/.055)**2))
  const base = mix(coat,silver,.92*belly + cheek*.71)
  return mix(base,silver,.14*pad).multiplyScalar(1-.44*fold-.34*orbit)
}

/** Each cross section bends as a whole. Keep its outline and the shares at its centre,
 * so even a seal rolling onto its back can settle without scanning the whole mesh. */
function support(root: Group, skin: Hold) {
  const pos = new V(), turn = new Quaternion()
  const axes = skin.bones.map(bone => {
    placeOf(bone,root,pos)
    return { bone, rest: pos.clone(), vertical: new V(), height: 0 }
  })
  const rings = profile.map(([x,y,h,w]) => {
    const shares: Shares = new Map()
    skin.weigh(new V(x,y,0),1,shares)
    const weights = axes.map(a => shares.get(a.bone) ?? 0)
    const points = Array.from({length:16}, (_,i) => {
      const p = new V(x,y+h*Math.cos(i*Math.PI/8),w*Math.sin(i*Math.PI/8))
      hideColour(p,0,0,0)
      return p
    })
    return { weights, points }
  })
  const axis = new V()
  return (up: V) => {
    for (const a of axes) {
      placeOf(a.bone,root,pos,turn)
      a.vertical.copy(up).applyQuaternion(turn.invert())
      a.height = pos.dot(up) - a.rest.dot(a.vertical)
    }
    let low = Infinity
    for (const { weights,points } of rings) {
      axis.set(0,0,0)
      let offset = 0
      for (let i=0;i<axes.length;i++) if (weights[i]) {
        axis.addScaledVector(axes[i].vertical,weights[i])
        offset += axes[i].height*weights[i]
      }
      for (const p of points) low = Math.min(low,offset+axis.dot(p))
    }
    return low
  }
}

export const buildSeal: IceBuilder<SealPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.name = 'Weddell seal'
  root.scale.setScalar(scale)
  const chest = joint(root,'chest')
  const loin = joint(chest,'loin',-.19), hips = joint(loin,'hips',-.32), rump = joint(hips,'rump',-.31)
  const shoulders = joint(chest,'shoulders',.28), neck = joint(shoulders,'neck',.26,.012)
  const head = joint(neck,'head',.249,.021), nose = joint(head,'nose',.421,.032)
  const jaw = joint(head,'jaw',.172,-.063), eyes = joint(head,'eyes',.235,.052)
  const back = new Chain([loin,hips,rump],joint(rump,'tail',-.33,-.075),[.5,.48,.42],[.39,.38,.23])
  const glance = new Chain([shoulders,neck,head],nose,[.27,.44,.54],[.2,.38,.42])
  const way = new V(1,0,0)
  const hide = strand(root,rump,[
    {bone:hips,at:new V(-.82),way,soft:.21},{bone:loin,at:new V(-.51),way,soft:.22},
    {bone:chest,at:new V(-.19),way,soft:.23},{bone:shoulders,at:new V(.28),way,soft:.22},
    {bone:neck,at:new V(.54),way,soft:.16},{bone:head,at:new V(.779),way,soft:.15},
  ])
  const lowest = support(root,hide), up = new V(), inverse = new Quaternion()
  const fins = sides.map(s => {
    const fore = joint(shoulders,s < 0 ? 'foreL' : 'foreR',.085,-.126,s*.343)
    const wrist = joint(fore,'wrist',-.143,-.052,s*.139)
    const hind = joint(rump,s < 0 ? 'hindL' : 'hindR',-.293,-.092,s*.11)
    const elbow = {at:new V(.365,-.126,s*.362),way:new V(0,-.31,s),along:.12,across:.087}
    const ankle = {at:new V(-1.12,-.09,s*.133),way:new V(-.6,0,s),along:.078,across:.079}
    return { s,fore,wrist,hind,elbow,ankle }
  })
  const flank = new V()
  const reach = (x:number,y:number,z:number) => Math.abs(z) - (.385 - .34*(x-.365) - 1.24*y*y)
  const skin = new Sculpt(ctx,chest,'Silver dapple',false,hide)
  // Split the two longest arcs under the chest at their spline midpoints.
  const outline = ctx.mobile ? profile : [
    ...profile.slice(0,6),[-.3475,-.0011,.3983,.4142],profile[6],[-.1025,0,.4272,.4481],...profile.slice(7),
  ]
  skin.loft(outline.map(([x,y,h,w]) => [x,y,0,h,w]),hideColour,{
    rings:28,nearRings:ctx.mobile ? 46 : 48,steps:2,grain:.09,fixedUp:[0,1,0],sockets:fins.flatMap(f => [f.elbow,f.ankle]),
  })
  for (const {s,fore,wrist,hind,elbow,ankle} of fins) {
    skin.over(strand(root,hide,[
      {bone:fore,at:elbow.at,way:elbow.way,soft:.105},
      {bone:wrist,at:new V(.222,-.178,s*.482),way:new V(-1,0,s*.3),soft:.1},
    ])).limb(elbow,[
      [.351,-.144,s*.431,.07,.099],[.264,-.171,s*.487,.056,.099],
      [.18,-.203,s*.5,.04,.115],[.063,-.246,s*.518,.028,.098],
      [-.026,-.265,s*.521,.016,.072],[-.07,-.247,s*.513,.006,.026],
    ],(p,top,side,t) => {
      // Run the first section along the ribs before the blade turns back.
      const blend = 1-smooth(t,0,.4)
      p.z += .11*side*blend
      p.x -= s*.036*side*blend
      const blade = mix(grey,velvet,.49+.18*top+.24*t*Math.cos(11*side))
      if (ctx.mobile || t >= .3) return blade
      const fade = (1-smooth(t,0,.3))*(1-smooth(reach(p.x,p.y,p.z),0,.11))
      return blade.lerp(hideColour(flank.copy(p),0,0,0),fade)
    },{
      rings:14,steps:2,grain:.08,fixedUp:[0,1,0],
    })
    skin.over(strand(root,hide,[{bone:hind,at:ankle.at,way:ankle.way,soft:.057}])).limb(ankle,[
      [-1.174,-.119,s*.16,.063,.077],[-1.25,-.162,s*.186,.051,.1],
      [-1.36,-.214,s*.209,.037,.124],[-1.48,-.25,s*.233,.024,.14],
      [-1.573,-.256,s*.263,.012,.104],[-1.619,-.246,s*.306,.005,.031],
    ],(p,top,side,t) => {
      p.x += .024*t*t*Math.cos(12*side)
      return mix(grey,slate,.52+.19*top+.29*Math.cos(12*side)*t)
    },{ rings:16,steps:2,grain:.09,fixedUp:[0,1,0] })
  }
  skin.over(fixed(root,head))
  skin.oval([1.177,.057,0],[.032,.035,.057],velvet,0,ctx.mobile ? 14 : 10)
  // Part the whisker pads below the nose. From a low seat the projecting
  // muzzle rises with her chin, so the corners turn up onto the cheeks.
  skin.loft([[1.199,.029,0,.002],[1.201,.002,0,.0026],[1.193,-.027,0,.0028],[1.176,-.058,0,.0036]],
    mix(velvet,grey,.46),{rings:5,steps:2,near:true})
  const glass = new Sculpt(ctx,eyes,'Wet eyes',true)
  for (const s of sides) {
    skin.oval([1.201,.069,s*.022],[.008,.016,.01],0x090e17,.32,6,'only')
    // A dark shallow dome sunk into the cheek. The catchlight follows the lid through a blink.
    glass.loft([[-.015,-.003,s*.151,.034],[0,0,s*.168,.042],[.009,.002,s*.179,.031],
      [.014,.003,s*.185,.006]],0x09121f,{axis:[0,1,0],rings:13,nearRings:ctx.mobile ? 20 : 15,steps:2})
    glass.oval([.021,.016,s*.179],[.007,.007,.005],0xbfe5ff,0,6)
    skin.loft([[1.082,.036,s*.147,.0015],[1.097,.021,s*.14,.0035],
      [1.118,-.014,s*.124,.0045],[1.139,-.046,s*.098,.005],
      [1.161,-.068,s*.064,.005],[1.176,-.068,s*.035,.0045],[1.176,-.058,0,.004]],
    velvet,{rings:5,steps:2,near:true})
    for (let i=-1;i<=1;i++) {
      skin.tube([[1.14,.004+i*.019,s*.117,.0026],[1.179,-.004+i*.025,s*.17,.0019],
        [1.166,-.03+i*.036,s*.241,.0006]],silver,5,2)
    }
  }
  glass.finish()
  // Let the hinge disappear into the cheek. Only the chin hangs below the smile.
  skin.over(fixed(root,jaw)).loft([[.945,-.046,0,.049,.094],[1.012,-.055,0,.048,.106],
    [1.063,-.064,0,.048,.116],[1.108,-.07,0,.042,.108],[1.169,-.056,0,.014,.056]],
  (p,top) => mix(mix(grey,silver,.92-.36*smooth(p.x,.98,1.13)),lip,smooth(top,.48,.86)),
  {rings:14,steps:3,grain:.08})
  skin.finish(false,({attributes:{position,uv,normal}},level) => {
    // The finer mesh puts a square of short faces around the elbow. Carry the
    // ribs' curvature out to the blade, across both copies of its seam.
    if (!ctx.mobile && !level) {
      const p = new V(), rib = new V(), n = new V()
      for (let i=0;i<position.count;i++) {
        p.fromBufferAttribute(position,i)
        const {x,y,z} = p
        const radius = Math.hypot((x-.365)/.12,(y+.126)/.087)
        if (radius >= 2 || Math.abs(z)<.2) continue
        // The flank tapers from .427 to .329 between the chest and neck.
        const blend = (1-smooth(radius,1,2))*(1-smooth(reach(x,y,z),0,.11))
        if (!blend) continue
        rib.set(.34,2.48*y,Math.sign(z)).normalize()
        n.fromBufferAttribute(normal,i).lerp(rib,.84*blend).normalize()
        normal.setXYZ(i,n.x,n.y,n.z)
      }
    }
    // Rest coordinates travel with the hide. Reserve negative V for seals.
    for (let i=0;i<uv.count;i++) uv.setXY(i,position.getX(i),position.getY(i)-2)
  })

  return { root, model: {
    length: 2.8, stand: STAND, nose, halfExtents: new V(1.65,.46,.63),
    pose(p,t) {
      const beat = unit(p.stroke)*Math.sin(p.strokePhase)
      const arch = signed(p.arch), bend = signed(p.bend)
      // Plant on the chest, bunch the hips, then let the chest come up as the weight moves aft.
      const hump = unit(p.hump), u = ((p.humpPhase/(2*Math.PI))%1+1)%1
      const plant = smooth(u,0,.3)*(1-smooth(u,SEAL_THROW[0],.7))
      const reach = smooth(u,.5,.7)*(1-smooth(u,SEAL_THROW[1],1))
      const gather = smooth(u,.15,SEAL_THROW[0])*(1-smooth(u,.75,1))
      const down = hump*(.27*plant-.093*reach), tuck = hump*.38*gather
      chest.position.set(0,0,0)
      chest.rotation.z = .16*arch - down
      back.spread(.45*bend+.27*beat,-.68*arch+tuck+down)
      // Uncurl the last joint onto the ice so the haunch takes the weight before the fans.
      rump.rotation.z -= .74*tuck
      const scratch = smooth(p.foreR,.32,.86)*Math.sin(p.scratch)
      glance.spread(-.71*signed(p.headYaw),.35*arch+.83*down-.65*signed(p.headPitch)
        + .054*scratch + .016*(1-unit(arch/.9))*Math.sin(t*1.4),.44*signed(p.headRoll)-.12*scratch)
      eyes.scale.y = 1-.97*unit(p.blink)
      jaw.rotation.z = -.59*unit(p.yawn)
      up.set(0,1,0)
      if (root.parent) up.applyQuaternion(inverse.copy(root.parent.quaternion).invert())
      up.applyQuaternion(inverse.copy(root.quaternion).invert())
      for (const {s,fore,wrist,hind} of fins) {
        const fold = 1-smooth(s*up.z,-.79,-.025)
        const lift = unit(s < 0 ? p.foreL : p.foreR)*(1-fold)
        const rub = s > 0 ? scratch : 0
        // Fold the low flipper against the ribs on a roll. The free wrist rubs under the chin.
        fore.position.z = s*(.343-.118*fold)
        // Draw the low flippers in before the weight reaches that side.
        const clear = smooth(-s*up.z,.025,.32)*smooth(up.y,.1,.62)
        fore.rotation.set(-s*(.09*lift+.29*clear),s*(2.74*lift-.41*fold),.12*(1-fold)*(1-lift)-.45*lift-.09*rub,'YXZ')
        wrist.rotation.set(-s*.09*lift,s*(.85*lift+.08*rub),-.19*rub)
        hind.rotation.set(.26*s*beat,.45*beat+.13*bend,.11*(1-hump)-.29*arch-1.14*tuck-.18*clear)
      }
      // Settle into the snow. The narrow contact during a hitch presses less skin in.
      const press = .023 - .008*hump - .006*(1-Math.abs(up.y))
      const lift = -STAND-lowest(up)-press
      chest.position.copy(up).multiplyScalar(lift)
    },
  } }
}
