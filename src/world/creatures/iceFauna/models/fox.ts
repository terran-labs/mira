import { Group, Quaternion, Vector3 as V, type BufferGeometry } from 'three/webgpu'
import { Chain, placeOf } from '../../chain'
import { PoseFade } from '../../fade'
import { solveLimb } from '../../rig'
import { fixed, strand } from '../../worldFauna/skin'
import { groom } from '../../worldFauna/groom'
import { Sculpt, joint, sides, color, mix, smooth, type Coat } from '../../worldFauna/sculpt'
import { signed, unit } from './face'
import type { FoxPose, IceBuilder } from './types'

const snow = color(0xfff8e9), shade = color(0x9cb5cf), deep = color(0x586d8c), soot = color(0x1c2839)
const STAND = .233

// Under the chin the tips hang free instead of lying flat against the belly.
function bibFall(p: V) {
  return smooth(p.x,.073,.135)*(1-smooth(p.x,.158,.2))*smooth(-p.y,.025,.104)
    * (1-smooth(Math.abs(p.z),.04,.092))
}

// Leave the muzzle and toes clean. The undercoat follows the same rows across the
// leg sockets, and the long ends follow the skin beneath them when the fox curls up.
function winterCoat(ctx: Coat) {
  const middle = 1260, phone = 1560
  const locks = (level: number) => level === 1 || (level === 0 && ctx.mobile)
  const roots = new Float32Array((ctx.mobile ? phone : middle) * 3)
  let next = 0
  const comb = groom(ctx, {
    hairs: [2740, phone, middle, 0], length: .03, root: 1.05, tip: 1.22,
    under(p, uv, n, shade, level) {
      // The first ring bends with both the leg and the belly. Tuck its
      // corners inside the coarser socket when the knee folds up.
      if ((level || ctx.mobile) && uv.x === 0 && Math.abs(p.y + .107) < 1e-6) {
        const x = p.x > 0 ? .12 : -.131, z = Math.sign(p.z)*.066
        const width = level === 2 ? .45 : .68
        // Pull the inside of the phone's elbow into the curve of the
        // chest. Without the intermediate ring it hangs below the fold.
        if (!level) p.y += .017*smooth(Math.sign(x)*(x-p.x),0,.054)
        p.x = x + (p.x-x)*width
        p.z = z + (p.z-z)*width
      }
      // At a distance every other ring is missing. Carry the fullness
      // of the brush on the two remaining rings and taper into the dock.
      if (level === 2 && p.x < -.21) {
        const radius = p.x < -.53 ? 3 : p.x < -.45 ? 1.09 : p.x < -.3 ? 1.07 : .81
        p.y = .014 + (p.y-.014)*radius
        p.z *= radius
        if (p.x > -.53 && p.x < -.3) p.x -= .018
      }
      const { x, y, z } = p
      const brush = 1-smooth(x,-.28,-.16)
      const long = (1-smooth(x,.165,.246))*smooth(y,-.22,-.12)
      const wave = Math.sin(53*x - 21*y + 39*Math.abs(z) + Math.sin(37*y))
      const lock = Math.sin(132*x - 65*y + 54*Math.abs(z) + 1.8*wave)
      // The grain turns from down the flanks to lengthwise along the brush.
      const row = x - .54*y - brush*(.79*(x+.21) + .46*y)
      const along = -.53*x - y - brush*(.47*(x+.21) - .78*y)
      // Short, fine hair rises between the eyes and runs down towards the toes.
      // Give front-facing surfaces width across Z so the rows never wrap around the brow.
      const face = smooth(x,.151,.214), paw = smooth(-y,.121,.199)
      const fine = Math.max(face,paw)
      const comb = face*(15*(x-.208)-12*(y-.081)) - paw*16*(y+.151)
      uv.set(3.1*(along + .4*Math.abs(z)) + .019*lock + comb,
        5.8*row + .036*wave + z*(17*fine + 6*bibFall(p)))
      const relief = (.62*wave+.38*lock)*long
      p.addScaledVector(n,relief*(level === 0 ? .0024 : level === 1 ? .0012 : 0))
      shade.multiplyScalar(1 + relief*(level === 0 ? .13 : .065))
    },
    thick(p,n,level) {
      if (p.x > .225 || p.y < -.2) return 0
      const fringe = Math.abs(n.y) + .63*Math.abs(n.x)
      if (locks(level)) {
        const breeches = smooth(-p.y,.045,.104)*(1-smooth(-p.y,.135,.18))
        return .12 + 1.7*fringe*fringe + 2*breeches + bibFall(p)
      }
      return .48 + fringe + .65*smooth(p.x,.044,.14) + 1.4*bibFall(p)
    },
    lie(p,n,random,along,hair) {
      const brush = 1-smooth(p.x,-.28,-.16)
      const ruff = smooth(p.x,.058,.15)
      const short = Math.max(smooth(p.y,.133,.182),smooth(p.x,.168,.231),smooth(-p.y,.13,.21))
      const tuft = Math.sin(54*p.x + 28*p.y + 44*Math.abs(p.z))
      along.set(-.54-.49*brush+.2*ruff+.16*tuft, -1+.77*brush, .3*(random()-.5))
      // Gather the loose ends into a few tapered points below the breast.
      const fall = bibFall(p), lock = 155*p.z + .55*tuft
      along.z -= .46*fall*Math.sin(lock)
      along.addScaledVector(n,-along.dot(n)*(1-.8*fall)).normalize()
      hair.flare = .25*Math.abs(n.y) + .08*random()
      hair.spread = 1.23
      const centre = 1-smooth(Math.abs(p.z),.008,.024)
      const length = .028+.009*ruff+.008*brush+fall*(.012*Math.cos(lock)-.02*centre)
      if (locks(hair.level)) {
        hair.shade.toArray(roots,next)
        next += 3
        hair.spread = hair.level === 1 ? 4.3 : 3.1
        hair.flare = .12
        return length*(1-.72*short)*(.65+.31*random())
      }
      return length*(1-.78*short)*(.62+.56*random())
    },
  })
  return (surface: BufferGeometry, level: number) => {
    const base = surface.attributes.position.count
    if (ctx.mobile && level === 0) {
      // On the coarse shoulder the inside of the socket can tip a belly
      // normal skyward. Follow the rib cage here, before combing the fur.
      const { position, normal, uv } = surface.attributes
      const n = new V(), rib = new V()
      for (let i = 0; i < base; i++) {
        const x = position.getX(i), y = position.getY(i)
        if (x < .012 || x > .111 || y > -.04 || y < -.134 || uv.getX(i) === 0) continue
        const weight = smooth(x,.012,.074)*(1-smooth(x,.074,.111))*smooth(-y,.04,.106)
        n.fromBufferAttribute(normal,i)
        rib.set(0,y-.008,position.getZ(i)).normalize()
        if (n.y <= rib.y) continue
        n.lerp(rib,weight).normalize()
        normal.setXYZ(i,n.x,n.y,n.z)
      }
    }
    next = 0
    comb(surface,level)
    if (!locks(level)) return
    // A broad lock represents many hairs. Keep the interpolated coat
    // colour at its root instead of giving the whole lock one dark streak.
    const { color } = surface.attributes
    for (let i = 0; i < next; i += 3) for (let k = 0; k < 3; k++) {
      const light = k === 2 ? 1.09 : 1
      color.setXYZ(base+i+k, roots[i]*light, roots[i+1]*light, roots[i+2]*light)
    }
  }
}

export const buildFox: IceBuilder<FoxPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.name = 'Winter fox'
  root.scale.setScalar(scale)
  const body = joint(root,'body'), haunch = joint(body,'haunch',-.078)
  const shoulders = joint(body,'shoulders',.055,.002)
  const neck = joint(shoulders,'neck',.06,.022), head = joint(neck,'head',.054,.035)
  const eyes = joint(head,'eyes',.08,.036), nose = joint(head,'nose',.163,.007)
  const powder = joint(head,'snow',.153,.018)
  const glance = new Chain([shoulders,neck,head],nose,[.65,1.08,1.4],[.205,.334,.461])
  const dock = joint(haunch,'tail1',-.103,.014), brush = joint(dock,'tail2',-.1)
  const curl = joint(brush,'tail3',-.096), end = joint(curl,'tail4',-.083)
  const tip = joint(end,'tip',-.085)
  const tail = new Chain([dock,brush,curl,end],tip,[1.55,1.29,1.08,.86],[.39,.29,.19,.13])
  const way = new V(1,0,0), down = new V(0,-1,0)
  const fur = strand(root,end,[
    {bone:curl,at:new V(-.46),way,soft:.053},{bone:brush,at:new V(-.377),way,soft:.057},
    {bone:dock,at:new V(-.281),way,soft:.063},{bone:haunch,at:new V(-.206),way,soft:.049},
    {bone:shoulders,at:new V(-.015),way,soft:.093},
    {bone:neck,at:new V(.115),way,soft:.046},{bone:head,at:new V(.167),way,soft:.042},
  ])
  const ears = sides.map(s => ({
    s, ear:joint(head,s < 0 ? 'earL' : 'earR',.03,.093,s*.054),
    socket:{at:new V(.199,.153,s*.054),way:new V(0,1,.34*s),along:.026,across:.034},
  }))
  const legs = [true,false].flatMap(fore => sides.map(s=>{
    const x = fore ? .12 : -.131, z = s*.066, base = fore ? shoulders : haunch
    const id = (fore ? 'fore' : 'hind') + (s < 0 ? 'L' : 'R')
    const upper = joint(base,id,x-base.position.x,-.028-base.position.y,z)
    const lower = joint(upper,id+'Lower',0,-.11)
    const foot = joint(lower,id+'Paw',0,-.133)
    const spec = {fore,upper:.11,lower:.111,ankle:.022}
    const goal = { at:new V(), turn:new Quaternion(), pole:new V(fore ? -1 : 1,0,0) }
    const socket = {at:new V(x,-.1,z),way:new V(0,-1,.39*s),along:fore ? .059 : .066,across:.046}
    return { fore,s,x,z,upper,lower,foot,spec,goal,socket }
  }))
  // One winter coat, from the blue shade beneath the brush to the short fur between the eyes.
  const suit = new Sculpt(ctx,body,'Winter ruff',false,fur)
  suit.loft([
    [-.545,.014,0,.009],[-.523,.014,0,.044],[-.469,.013,0,.083,.077],
    [-.424,.01,0,.093,.087],[-.348,.012,0,.086,.079],[-.274,.015,0,.079,.072],
    [-.217,.008,0,.084,.078],[-.173,.001,0,.115,.105],[-.131,0,0,.128,.117],
    [-.046,.006,0,.129,.116],[.012,.007,0,.134,.119],[.074,.008,0,.141,.124],
    [.111,.011,0,.143,.13],[.148,.024,0,.137,.124],[.174,.044,0,.119,.113],
    [.202,.068,0,.106,.116],[.225,.075,0,.097,.105],[.245,.075,0,.081,.085],
    [.259,.066,0,.052,.053],[.273,.055,0,.033,.038],[.297,.054,0,.028,.031],
    [.323,.057,0,.016,.018],
  ],(p,top,side)=>{
    // The cheek fans out above the chin. The throat hangs in a point between the forelegs.
    const bib = smooth(p.x,.036,.11)*(1-smooth(p.x,.13,.2))
    const ruff = smooth(p.x,.17,.2)*(1-smooth(p.x,.22,.26))
    p.z *= 1-ruff*(1-smooth(p.y,.028,.094))*.25+.38*ruff*Math.min(0,top)
    // On the coarser phone ring the widest point sits just above the eye.
    if (ctx.mobile) p.z *= 1-.12*ruff*smooth(top,.04,.29)*(1-smooth(top,.34,.71))
    const throat = bib*smooth(-top,.66,1)
    p.z *= 1-.32*throat
    p.y -= .009*throat*throat
    const cheek = ruff*smooth(Math.abs(side),.25,.92)
    const under = smooth(-top,.04,.94)
    const brush = 1-smooth(p.x,-.32,-.2)
    const rootShade = smooth(p.x,-.53,-.34)*brush
    const back = mix(shade,snow,.66+.3*top+.23*bib-.12*cheek-.27*rootShade)
    return mix(back,deep,.36*under+.27*rootShade*under-.15*bib*under)
  },{fixedUp:[0,1,0],rings:14,steps:2,grain:3,
    sockets:[...ears.map(e=>e.socket),...legs.map(l=>l.socket)]})
  for (const {s,ear,socket} of ears) {
    suit.over(strand(root,fur,[{bone:ear,at:socket.at,way:socket.way,soft:.015}])).limb(socket,[
      [.2,.16,s*.054,.025,.036],[.202,.18,s*.055,.024,.029],
      [.201,.197,s*.057,.017,.018],[.2,.208,s*.058,.01,.009],[.199,.212,s*.058,.004,.004],
    ],(p,top,side,t)=>{
      if (ctx.mobile) {
        // Tuck the outer base of the ear into the sloping skull.
        const base = smooth(s*side,0,.93)*(1-smooth(t,0,.43))
        p.y -= .029*base
        p.z -= s*.004*base
      }
      const hollow = smooth(-top,.18,.88)*(1-smooth(t,.41,.76))
      p.x -= .009*hollow
      return mix(snow,deep,hollow*(1-.25*Math.abs(side)))
    },{fixedUp:[-1,0,0],rings:10,steps:2,grain:3})
  }
  for (const {x,z,s,upper,lower,foot,socket,fore} of legs) {
    const leg = strand(root,fur,[
      {bone:upper,at:socket.at,way:down,soft:.052},
      {bone:lower,at:new V(x,-.138,z),way:down,soft:.034},
      {bone:foot,at:new V(x,-.249,z),way:down,soft:.018},
    ])
    suit.over(leg).limb(socket,[
      [x,-.107,z,fore ? .056 : .062,.045],[x,-.144,z,fore ? .038 : .042,.035],
      [x,-.177,z,.029,.026],[x,-.211,z,.021,.02],[x,-.239,z,.02,.021],
      [x+.012,-.249,z,.033,.026],[x+.018,-.262,z,.038,.028],[x+.016,-.271,z,.034,.026],
    ],(_,top,side,t)=>mix(shade,snow,.43+.28*side*s+.1*top-.16*smooth(t,.69,1)),
    {fixedUp:[1,0,0],rings:8,steps:2,grain:3})
  }
  suit.over(fixed(root,head)).loft([[.312,.064,0,.011,.014],[.323,.067,0,.013,.017],
    [.332,.065,0,.006,.011]],soot,{rings:8})
  const glass = new Sculpt(ctx,eyes,'Fox eyes',true)
  for (const s of sides) {
    // A shallow dome lies across the slope of the cheek, with its rim under the fur.
    glass.loft([[-.007,0,s*.055,.009,.011],[0,0,s*.059,.011,.014],
      [.004,0,s*.061,.008,.01],[.006,0,s*.062,.002,.002]],
    0x0b101a,{rings:12,nearRings:16,steps:1,fixedUp:[0,1,0]})
    glass.oval([.004,.004,s*.064],[.0024,.0024,.002],0xe6f5ff,0,5)
    suit.loft([[.29,.05,s*.034,.0008],[.296,.044,s*.03,.0015],
      [.319,.045,s*.02,.0008]],soot,{rings:5,near:'only'})
  }
  glass.finish(false,(surface,level)=>{
    if (level !== 2) return
    // Keep the blink. Eight triangles on each cheek are enough for
    // the exposed cap of the eye, with no hidden hemisphere.
    const {position,normal} = surface.attributes, faces: number[] = []
    let i = 0
    for (const s of sides) {
      const centre = i++
      position.setXYZ(centre,.006,0,s*.062)
      normal.setXYZ(centre,.8,0,s*.6)
      for (let k = 0; k < 8; k++) {
        const a = s*k*Math.PI/4, x = Math.cos(a), y = Math.sin(a)
        position.setXYZ(i,.0084*x,.011*y,s*(.058-.0112*x))
        normal.setXYZ(i,.64+.36*x,.6*y,s*(.48-.48*x))
        faces.push(centre,i,centre+1+(k+1)%8)
        i++
      }
    }
    surface.setIndex(faces)
  })
  suit.over(fixed(root,powder)).oval([.322,.079,0],[.014,.008,.015],0xffffff,0,7,true)
  suit.oval([.33,.073,.008],[.009,.007,.009],0xe3f4ff,0,6,true)
  suit.finish(true, winterCoat(ctx))
  const target = new V(), pad = new V(), inverse = new Quaternion()
  const fade = new PoseFade([body,haunch,shoulders,neck,head,dock,brush,curl,end,...ears.map(e=>e.ear)],
    [body.position],legs.map(l=>l.goal.at),.35)
  return {root,model:{
    length:.85,stand:STAND,nose,halfExtents:new V(.56,.25,.16),fade,
    pose(p,t) {
      const sleep = unit(p.curl), free = 1-sleep
      const leap = free*unit(p.pounce), bow = free*unit(p.playBow)
      const low = sleep+free*unit(p.crouch), listen = free*unit(p.ears)*smooth(p.headPitch,.12,.45)
      const gait = free*unit(p.gait), bound = smooth(gait,.5,1)
      const phase = p.stride*Math.PI*2
      body.position.set(0,-.095*low-.04*bow+.009*gait*Math.sin(2*phase),-.018*listen)
      body.rotation.set(0,0,-.28*bow-.12*leap+.11*bound*Math.sin(phase))
      haunch.rotation.set(0,.32*sleep,.17*bound*Math.sin(phase-.55)+.14*bow)
      glance.spread(-.87*free*signed(p.headYaw)-2.65*sleep,
        .33*bow-.2*leap-.26*sleep-.67*free*signed(p.headPitch),.9*free*signed(p.headRoll))
      eyes.scale.y = 1-.965*Math.max(sleep,unit(p.blink))
      powder.scale.setScalar(Math.max(.001,unit(p.snow ?? 0)))
      for (const {s,ear} of ears) {
        ear.rotation.set(s*(.035+.425*sleep),s*.19*listen,.21-.45*unit(p.ears)+.54*sleep+.075*Math.sin(4*t+s))
      }
      // The last part of the brush follows the base. In sleep its tip comes round over the nose.
      tail.trail(t,.066,(at,a)=>{
        a.y = 3.31*sleep + free*(1.08*signed(p.tailSway)+.23*gait*Math.sin(phase+(at-t)*8))
        a.z = free*(.36-1.33*signed(p.tailLift)-.52*bow+.084*Math.sin(at*2.4))+.19*sleep
      })
      if (sleep > .62) {
        placeOf(nose,body,target)
        target.sub(haunch.position).applyQuaternion(inverse.copy(haunch.quaternion).invert())
        target.x += .032
        target.y -= .01
        tail.reach(pad.copy(tail.end).lerp(target,smooth(sleep,.62,1)))
      }

      for (const leg of legs) {
        const {fore,s,x,z,goal} = leg
        const offset = (fore ? 0 : .5) + (s < 0 ? .5*(1-bound) : 0)
        const cycle = p.stride + offset, u = cycle-Math.floor(cycle)
        const plant = .48-.16*bound, swing = unit((u-plant)/(1-plant))
        const step = gait > .75 ? .587 : gait > .4 ? .55 : .4
        const walk = smooth(gait,0,.22)
        const stride = walk*step*plant*(u < plant ? .5-u/plant : smooth(swing,0,1)-.5)
        const lifted = fore && s > 0 ? listen : 0
        goal.at.set(x + stride + (fore ? .093 : -.038)*bow + .033*lifted,
          -STAND + .046*walk*Math.sin(Math.PI*swing)+.058*lifted,z)
        if (leap || sleep) {
          placeOf(leg.upper,root,pad)
          pad.x += (fore ? .151 : -.14)*leap + (fore ? -.045 : .053)*sleep
          pad.y -= .122*leap+.101*sleep
          pad.z -= s*.038*leap
          goal.at.lerp(pad,leap+sleep)
        }
      }
      fade.carry()
      for (const leg of legs) solveLimb(leg,root,leg.spec,leg.goal)
    },
  }}
}
