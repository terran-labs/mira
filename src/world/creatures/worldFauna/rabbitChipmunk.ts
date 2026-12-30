import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import type { LegSpec } from '../plan'
import { groom } from './groom'
import { color, joint, mix, Sculpt, sides, smooth, type Coat, type Paint } from './sculpt'
import { fixed, strand, type Hold } from './skin'
import type { SmallAnimal } from './small'
import { cut, smallLegs } from './smallSkeleton'
import { sitUp } from './speciesSmall'

const V = THREE.Vector3
const cream = color(0xf3e6cd), ink = color(0x39241b), fawn = color(0xc69c72)
const agouti = color(0x90715a), silver = color(0xa08a74), russet = color(0xa85f30)
const chestnut = color(0x6b3920), rose = color(0xc47e72), umber = color(0x1b1410)

type Kind = 'cottontail' | 'kit' | 'chipmunk'
type Leg = ReturnType<typeof smallLegs>['legs'][number]

// The eyes and stripe boundaries are landmarks in the unbent coat.
function pelt(kind: Kind, eye: THREE.Vector3): Paint {
  const chip = kind === 'chipmunk'
  const base = chip ? russet : kind === 'kit' ? silver : agouti
  return (p,h) => {
    const {x,y,z} = p
    const guard = Math.sin(x*221+y*107)*Math.cos(z*323-y*151)
    const under = mix(base, ink, .22*smooth(h,.32,1) + .09*guard)
    const fur = mix(under, cream, .88*(1-smooth(h,-.91,-.32)))
    if (chip) {
      // One central dark band and two on each flank, tapering into the shoulders.
      const angle = Math.acos(THREE.MathUtils.clamp(h,-1,1))
      const saddle = smooth(x,-.074,-.052)*(1-smooth(x,.016,.054))*(1-smooth(angle,1.21,1.43))
      const band = smooth(Math.cos(10*angle),-.68,.61)
      const back = mix(fur, mix(cream,ink,band), saddle)
      const d = y - (.083 - .23*(x-eye.x))
      const mask = smooth(x,.031,.061)*(1-smooth(x,.096,.12))*smooth(Math.abs(z),.009,.019)
      const cheeks = mix(back,cream,mask*(1-smooth(Math.abs(Math.abs(d)-.011),.002,.007)))
      const orbit = 1-smooth(Math.hypot(x-eye.x,y-eye.y),.004,.011)
      return mix(mix(cheeks,ink,mask*(1-smooth(Math.abs(d),.004,.009))),umber,orbit)
    }
    const orbit = Math.hypot((x-eye.x)/.025,(y-eye.y)/.018)
    const rim = smooth(Math.abs(z),.03,.048)*(1-smooth(orbit,.86,1.57))
    const brow = mix(fur,fawn,rim*.87)
    const jaw = smooth(x,.134,.168)*(1-smooth(y,.151,.178))
    return mix(mix(brow,cream,.73*jaw),ink,.74*(1-smooth(orbit,.52,.86)))
  }
}

// The first ring meets the belly at the socket. The last rings turn around
// the heel onto the long flat sole, keeping the wrist and toes in one skin.
function paw(body: Sculpt, leg: Leg, chip: boolean, tint: THREE.Color, coat: Hold) {
  const { spec, elbow, wrist, socket, hold, limb } = leg
  const { fore, hipX, hipY:h, footX:x, footZ:z, ankle } = spec
  const haunch = !chip && !fore
  const length = chip ? (fore ? .016 : .034) : (fore ? .033 : .088)
  const breadth = chip ? (fore ? .006 : .008) : (fore ? .012 : .017)
  const w = h * (fore ? .157 : .34)
  const knee = .6*elbow.x + .4*x
  const y = Math.max(wrist.y + .12*h, Math.min(.56*h, elbow.y))
  // The folded knee sits directly above the toes. A diagonal division here
  // makes the front of the knee follow the foot through the whole bound.
  const grip = strand(hold.root, hold, [
    {bone:limb.foot, at:new V(x, ankle*2.05, z), way:new V(0,-1,0), soft:ankle*.81},
  ])
  // Continue the flank's weights across the top of the folded thigh. Below
  // the hock the same bones and weights as before carry the heel and toes.
  body.over(haunch ? {
    root:coat.root, bones:coat.bones,
    weigh(p,amount,shares) {
      const flank = smooth(p.y,wrist.y,.82*h)
      if (flank > 0) coat.weigh(p,amount*flank,shares)
      if (flank < 1) grip.weigh(p,amount*(1-flank),shares)
    },
  } : grip)
  const sections = [
    [hipX*.75+knee*.25,.66*h,z*1.04,Math.max(.012,w*1.31),w*1.01],
    [knee,y,z*1.06,w*1.15,w*.94],
    [knee*.66+wrist.x*.34,y*.63+wrist.y*.37,z,w*.89,w*.8],
    [knee*.28+wrist.x*.72,y*.26+wrist.y*.74,z,w*.68,w*.58],
    [wrist.x,wrist.y,wrist.z,w*.51,w*.5],
    [(wrist.x+x)/2,(wrist.y+2*ankle)/2,z,breadth*.78,breadth*.76],
    [x,ankle*2,z,breadth*.74,breadth*.72],
    [x,ankle*1.31,z,ankle*1.12,breadth*.83],
    [x+length*.13,ankle*.97,z,ankle*.96,breadth*.95],
    [x+length*.53,ankle*.76,z,ankle*.75,breadth],
    [x+length*.84,ankle*.62,z,ankle*.61,breadth*.84],
    [x+length,ankle*.46,z,ankle*.26,breadth*.35],
  ]
  const profile = body.mobile || chip ? sections.filter((_,i)=>i!==3 && i!==5 && i!==9) : sections
  body.limb(socket, profile, (p,top,side,t) => {
    const turn = smooth(2-p.y/ankle,0,1) * Math.PI/2
    const radius = p.y > ankle ? ankle*1.12 : p.y < ankle*.5 ? ankle*.26 : p.y*.985
    if (turn > 0) {
      p.x += top * radius * (Math.cos(turn)-1)
      p.y += top * radius * Math.sin(turn)
    }
    p.y += (haunch ? .11 : .17)*h*side*Math.sign(z)*(1-smooth(t,0,.27))
    const pale = haunch ? .12*(1-smooth(p.y,wrist.y,.7*h)) : .12
    return mix(tint, chip ? fawn : cream, pale+.58*smooth(t,.15,1))
  }, {rings:8,nearRings:body.mobile ? 7 : 10,steps:1,fixedUp:[1,0,0]})
}

function rabbitEar(body: Sculpt, root: THREE.Group, head: THREE.Group, side: number, kit: boolean) {
  const ear = joint(head,side>0 ? 'Right ear' : 'Left ear',-.058,.055,.023*side)
  const tip = joint(ear,'Ear tip',-.013,.069,side*.008)
  const length = kit ? .116 : .139
  const up = new V(0,1,0)
  body.over(strand(root,head,[
    {bone:ear,at:new V(0,.239,0),way:up,soft:.014},
    {bone:tip,at:new V(0,.301,0),way:up,soft:.033},
  ]))
  body.loft([
    [.065,.218,.022*side,.009,.008],
    [.063,.237,.023*side,.01,.013],
    [.054,.23+length*.35,.027*side,.009,.019],
    [.047,.23+length*.61,.032*side,.008,.021],
    [.046,.23+length*.83,.036*side,.006,.017],
    [.048,.23+length*.96,.038*side,.004,.009],
    [.05,.23+length,.038*side,.002,.003],
  ], (p,h,f,t) => {
    const inside = smooth(-h,.13,.63)*(1-smooth(t,.73,.96))
    p.x -= .006*inside*(1-f*f)*smooth(t,0,.35)
    const rim = mix(kit ? silver : agouti,ink,smooth(t,.65,.97))
    return mix(rim,mix(rose,cream,smooth(Math.abs(f),.28,.96)),inside)
  }, {rings:12,steps:2,grain:3})
  return (t:number, pace:number, alert:number) => {
    const flick = Math.max(0,Math.cos(t*1.85+side))**36*(1-pace)
    const sweep = kit && side<0 ? .81-.27*alert : .04-.13*alert
    ear.rotation.x = side*(.19+.072*Math.sin(t*.85+side)+flick*.28-.09*pace)
    ear.rotation.z = sweep*(1-pace)+.76*pace+.038*Math.sin(t*1.6)+.14*flick
    tip.rotation.z = .08+.16*pace+.08*flick+.052*Math.sin(t*2.4+side)
  }
}

function brush(body: Sculpt, root: THREE.Group, hips: THREE.Group) {
  const tail = joint(hips,'Brush',-.028,.008)
  const curve = joint(tail,'Brush bend',-.058,.025)
  const tip = joint(curve,'Brush tip',-.03,.057)
  body.over(strand(root,hips,[
    {bone:tail,at:new V(-.07,.053,0),way:new V(-1,.24,0),soft:.014},
    {bone:curve,at:new V(-.125,.077,0),way:new V(-1,.9,0),soft:.033},
    {bone:tip,at:new V(-.156,.132,0),way:new V(-.3,1,0),soft:.039},
  ]))
  body.loft([[-.059,.053,0,.006],[-.08,.053,0,.009],[-.105,.061,0,.013],
    [-.13,.079,0,.017],[-.149,.105,0,.021],[-.16,.134,0,.02],[-.159,.158,0,.014],
    [-.15,.175,0,.007],[-.143,.181,0,.001]],
    (_p,h,f,t)=>mix(mix(chestnut,fawn,Math.abs(f)*.85),cream,smooth(t,.75,1)),
    {rings:12,steps:2,grain:3})
  const move = (t:number, pace:number, stride:number, alert:number, play:number, rise:number) => {
    const wave = 2*Math.PI*stride
    const flick = Math.max(0,Math.sin(t*2.1))**15*(1-pace)
    // Counter the haunch rotation so the brush clears the floor as the animal sits.
    tail.rotation.z = .26*pace+.06*pace*Math.sin(wave)-.96*rise
    curve.rotation.z = .35*pace+.11*pace*Math.sin(wave-.75)-.09*rise
    tip.rotation.z = .27*pace+.17*pace*Math.sin(wave-1.6)
    tail.rotation.y = .52*play*Math.sin(t*9.2)
    curve.rotation.x = .16*Math.sin(.82*t)*(1-pace)+.32*flick-.46*alert*(1-pace)
    tip.rotation.x = .32*flick+.08*Math.sin(1.5*t)
  }
  return { joints:[tail,curve,tip],move }
}

// Bright pinpricks sit on the forward upper quadrant. Keep the lower edge
// round and let the coloured orbit in the coat form the brow.
function features(ctx: Coat, root: THREE.Group, head: THREE.Group, eye: THREE.Vector3, kind: Kind) {
  const chip = kind === 'chipmunk'
  const r = chip ? .007 : kind === 'kit' ? .014 : .012
  const [x,y,z] = eye.toArray()
  const face = new Sculpt(ctx,root,'Eyes and nose',true,fixed(root,head))
  for (const side of sides) {
    face.oval([x,y,z*side],[r*1.09,r*.98,r*.69],ctx.mobile ? 0x1a1412 : 0x291910,.05,ctx.mobile ? 8 : 10)
    if (!ctx.mobile) face.oval([x+r*.22,y+r*.02,(z+.36*r)*side],[r*.77,r*.81,r*.43],0x110f10,.04,8)
    face.oval([x+.46*r,y+.36*r,(z+.69*r)*side],[r*.155,r*.14,r*.092],0xfff8e6,0,5,'only')
  }
  const nose = joint(head,'Twitching nose',chip ? .042 : .061,chip ? -.014 : -.009)
  face.over(fixed(root,nose))
  if (chip) face.oval([.121,.06,0],[.004,.0036,.005],0x39221c,-.2,8)
  else face.oval([.182,.167,0],[.006,.006,.01],0x714740,-.27,9)
  face.finish()

  const hairs = new Sculpt(ctx,root,'Whiskers',false,fixed(root,head))
  for (const side of sides) {
    const length = chip ? .032 : .063
    const count = ctx.mobile ? 2 : 5
    for (let j=0; j<count; j++) {
      const x = (chip ? .104 : .165) - .05*length*ctx.random()
      const y = (chip ? .057 : .158) + length*.025*(j-(count-1)/2)
      const z = (chip ? .014 : .022)*side
      const dy = length*(.68*j/(count-1)-.34)
      const dx = length*(.2-.41*ctx.random())
      hairs.loft([[x,y,z,length*.006],...(ctx.mobile ? [] : [[x+dx*.3,y+.58*dy,z+length*.52*side,length*.004]]),
        [x+dx,y+dy-.07*length,z+length*side,.00005]],j%2 ? ink : cream,{rings:4,steps:1,near:'only'})
    }
  }
  hairs.finish()
  return nose
}

/** A single weighted surface from the haunch to the muzzle and down all four legs. */
export function valleyHopper(ctx: Coat, root: THREE.Group, kind: Kind, specs: readonly LegSpec[], height: number): SmallAnimal {
  return drain(valleyHopperSteps(ctx, root, kind, specs, height))
}

export function* valleyHopperSteps(ctx: Coat, root: THREE.Group, kind: Kind, specs: readonly LegSpec[], height: number): Generator<SliceStep, SmallAnimal> {
  const chip = kind === 'chipmunk', kit = kind === 'kit'
  const trunk = joint(root,'Trunk',0,height)
  const fore = specs.find(s=>s.fore)!, rear = specs.find(s=>!s.fore)!
  const hips = joint(trunk,'Haunches',rear.hipX,rear.hipY-height)
  const chest = joint(trunk,'Shoulders',fore.hipX,fore.hipY-height)
  const head = joint(chest,chip ? 'Chipmunk head' : 'Rabbit head',
    (chip ? .079 : .121)-fore.hipX,(chip ? .074 : .176)-fore.hipY)
  const back = strand(root,hips,[
    cut(chest,chip ? -.007 : -.018,chip ? .044 : .094),
    {bone:head, at:chip ? new V(.047,.074,0) : new V(.075,.164,0),
      way:new V(.8,.76,0),soft:chip ? .022 : .047},
  ])
  const { skin,legs,sockets,joints } = smallLegs(back,specs,chest,hips)
  // Open the side of the flank above the folded knee. With a narrow hole
  // beneath the belly the outer thigh turns back into the body at takeoff.
  for (const {socket,spec} of legs) {
    socket.at.y = spec.hipY*.66
    socket.at.z = spec.footZ
    socket.along = spec.hipY*(spec.fore ? .32 : .55)
    socket.across = spec.hipY*(spec.fore ? .29 : .48)
  }
  const body = new Sculpt(ctx,root,'Valley coat',false,skin)
  const eye = chip ? new V(.081,.079,.028) : new V(.122,.201,kit ? .061 : .056)
  const shape = chip ? [
    [-.078,.048,0,.007,.009],[-.068,.052,0,.026,.029],[-.05,.054,0,.034,.034],
    [-.003,.055,0,.03,.029],[.02,.056,0,.029,.026],
    [.033,.061,0,.028,.024],[.054,.073,0,.029,.028],
    [.067,.077,0,.033,.032],[.081,.076,0,.031,.03],[.093,.071,0,.025,.026],
    [.107,.065,0,.018,.02],[.121,.06,0,.006,.007],
  ] : [
    [-.167,.107,0,.024,.029],[-.15,.111,0,.067,.064],[-.119,.118,0,.091,.086],
    [-.087,.121,0,.1,.096],[-.046,.118,0,.095,.089],[-.005,.111,0,.081,.075],
    [.029,.12,0,.079,.07],[.052,.138,0,.09,.065],[.072,.15,0,.097,.059],
    [.085,.164,0,kit ? .099 : .093,kit ? .064 : .059],
    [.103,.186,0,kit ? .082 : .076,kit ? .067 : .062],
    [.122,.192,0,kit ? .071 : .065,kit ? .065 : .06],
    [.144,.182,0,.055,.052],[.163,.168,0,.037,.041],
    [.177,.165,0,.021,.03],[.183,.167,0,.009,.017],
  ]
  // Sample the dorsal stripe on the centreline at every distance. The finest
  // pairs of stripes blend together on the far silhouette.
  body.loft(shape,pelt(kind,eye),{sockets,fixedUp:[0,1,0],steps:2,
    rings:chip ? 47 : 21,nearRings:chip ? (ctx.mobile ? 28 : 30) : (ctx.mobile ? 18 : 22),
    farRings:chip ? undefined : 8,grain:chip ? 3 : 2})
  yield
  for (const leg of legs) { paw(body,leg,chip,chip ? russet : kit ? silver : agouti,skin); yield }

  const ears: ReturnType<typeof rabbitEar>[] = []
  const tail = chip ? brush(body,root,hips) : undefined
  if (chip) {
    body.over(fixed(root,head))
    for (const s of sides) {
      body.loft([[.052,.092,.019*s,.006,.006],[.052,.104,.022*s,.009,.012],
        [.05,.115,.025*s,.006,.009],[.049,.12,.026*s,.002,.004]],
        (_p,h)=>mix(chestnut,fawn,smooth(h,-.65,.6)),{rings:9,steps:2})
    }
  } else {
    body.over(fixed(root,hips))
    body.oval([-.168,.114,0],[.043,.046,.041],0xf5ebd7,-.35,12)
    for (const side of sides) ears.push(rabbitEar(body,root,head,side,kit))
    body.over(fixed(root,head))
    for (const side of sides) {
      body.oval([.158,.156,side*.016],[.026,.021,.024],0xc7a382,-.18,8)
      body.loft([[.184,.164,0,.0008],[.184,.154,side*.004,.001],
        [.178,.148,side*.017,.0004]],ink,{rings:4,steps:1,near:'only'})
    }
  }
  const rounded = new V()
  const comb = groom(ctx,{
    hairs:chip ? [760,52,0,0] : [1030,72,0,0],length:chip ? .005 : .008,root:.89,tip:1.11,
    // On the coarse rings a single bright face cuts across the haunch in
    // flight. Give both sides of the seam the same rounded flank normal.
    under:chip ? undefined : (p,_uv,n) => {
      const side = smooth(Math.abs(p.z),.039,.073)
      const fold = smooth(p.y,.04,.065)*(1-smooth(p.y,.085,.123))
      const share = side*fold*(1-smooth(Math.abs(p.x-rear.hipX),.036,.071))
      if (share > 0) n.lerp(rounded.set(p.x-rear.hipX,p.y-.117,p.z).normalize(),share).normalize()
    },
    thick(p) {
      if (chip) return p.x<-.078 ? 3 : p.x>.061 || p.y<.018 ? 0 : 1
      return p.x>.123 || p.y>.254 || p.y<.024 ? 0 : 1
    },
    lie(p,n,random,along,hair) {
      const brush = chip && p.x<-.076
      along.set(-1,brush ? 2.2 : -.34,.36*random()-.18)
      along.addScaledVector(n,-along.dot(n)).normalize()
      hair.spread = brush ? 1.55 : 1.12
      return (brush ? .011 : chip ? .005 : p.x<-.136 ? .012 : .008)*(.6+.7*random())
    },
  })
  yield
  yield* body.finishSteps(false,(surface,level) => { comb(surface,level) })
  yield
  const nose = features(ctx,root,head,eye,kind)
  let earTime = NaN, earPace = 0, lastPace = 0
  return {
    rig:{root,trunk,legs:joints,fold:chip ? [.7,.35] : [.6,.3]},
    turns:[trunk,hips,chest,head,...tail?.joints ?? []],
    lookout:!chip,
    posture(pose,member,look) {
      const up = Math.max(look.alert,look.play ?? 0)
      if (chip) {
        const sit = Math.max(up,look.feed)*(1-look.rest)
        sitUp(pose,member,1.2*sit,sit,[.075,.06])
      } else sitUp(pose,member,.85*up,up,[.13,.15])
    },
    animate(t,look) {
      const {feed,alert,turn,rest,pace,stride} = look
      const play = (look.play ?? 0)*(1-pace)
      const rise = chip ? 1.2*Math.max(feed,alert,play)*(1-rest) : .85*Math.max(alert,play)
      const dip = feed*(1-alert)
      const beat = Math.sin(2*Math.PI*stride)*pace
      if (!chip) {
        // A visiting rabbit springs and twists over its haunches. The leg solve
        // that follows still has the same foot targets and room-time stride.
        const hop = play * Math.max(0,Math.sin(t*2.9))**6
        trunk.position.y = height + .065*hop
        trunk.rotation.y = .22*hop*Math.sin(t*8.5)
      }
      // The girdles pivot through the hip centres, leaving the planted feet to the existing IK.
      hips.rotation.z = .063*beat
      chest.rotation.z = -.07*beat-.052*dip+.017*Math.sin(t*3.2)*(1-pace)
      head.rotation.z = -.74*rise-.12*pace+.03*Math.sin(t*3.7)-.18*rest
        - dip*(chip ? .24+.055*Math.sin(t*24) : .53+.06*Math.sin(t*9))
      head.rotation.y = turn*alert*.83+.22*Math.sin(t*.86)*(1-alert)*(1-dip)*(1-pace)
      if (chip) head.rotation.z += .08*play*Math.sin(t*6.5)
      head.rotation.x = chip ? .2*play*Math.sin(t*3.4) : .18*play*Math.sin(t*2.6)
      const sniff = chip ? Math.sin(t*21) : (1+.4*play)*((1-play)*Math.sin(t*21)+play*Math.sin(t*28))
      nose.position.y = (chip ? -.014 : -.009)+.0012*sniff*(1-.6*pace)
      if (!chip) {
        // A car pulling away can end a detour mid-bound. Give the ears a
        // tenth of a second to unfold without delaying the feet or the gaze.
        const dt = t-earTime
        if (dt > 0) earPace = Math.max(pace,earPace-10*dt)
        // Hold a paused redraw, but take independent poses at the same time
        // (the shield fit) and clock resets as given.
        else if (dt !== 0 || pace !== lastPace) earPace = pace
        earTime = t
        lastPace = pace
        for (const move of ears) move(t,earPace,Math.max(alert,play))
      }
      tail?.move(t,pace,stride,alert,play,rise)
    },
  }
}
