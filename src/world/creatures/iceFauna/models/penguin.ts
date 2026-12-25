import { Euler, Group, Quaternion, Vector3 as V } from 'three/webgpu'
import { Chain, limitTurn, placeOf } from '../../chain'
import { fixed, strand } from '../../worldFauna/skin'
import { Sculpt, joint, sides, color, mix, smooth } from '../../worldFauna/sculpt'
import { signed, unit } from './face'
import type { IceBuilder, PenguinPose } from './types'

const black = 0x132132, white = 0xfffaed
const snow = color(white), night = color(black), horn = color(0xc8875c)
const STAND = .32
const ANKLE = new V(-.02,-.244,0)
const MAX_LEAN = Math.PI / 18
const HEAD_LIMIT = 1.1
export const buildPenguin: IceBuilder<PenguinPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.name = 'Adélie'
  root.scale.setScalar(scale)
  const body = joint(root,'body')
  const tail = joint(body,'tail',-.069,-.214)
  const chest = joint(body,'chest',0,.07)
  const throat = joint(chest,'throat',.014,.092)
  const head = joint(throat,'head',.007,.067)
  const eyes = joint(head,'eyes',.044,.065)
  const jaw = joint(head,'jaw',.077,.043)
  const nose = joint(head,'nose',.17,.057)
  const neck = new Chain([chest,throat,head],nose,[.32,.71,HEAD_LIMIT],[.12,.32,.56])
  const bank = new Quaternion(), lean = new Quaternion(), parent = new Quaternion()
  const correction = new Quaternion(), angles = new Euler(), point = new V()
  const way = new V(0,1,0)
  const coat = strand(root,tail,[
    {bone:body,at:new V(-.092,-.237),way:new V(1,.62,0),soft:.058},
    {bone:chest,at:new V(0,.07),way,soft:.073},
    {bone:throat,at:new V(0,.162),way,soft:.056},
    {bone:head,at:new V(0,.225),way,soft:.044},
  ])
  const limbs = sides.map(s => {
    const wing = joint(chest,s < 0 ? 'flipperL' : 'flipperR',0,.06,s*.107)
    const tip = joint(wing,'blade',-.036,-.137,s*.052)
    const foot = joint(body,s < 0 ? 'footL' : 'footR',ANKLE.x,ANKLE.y,s*.058)
    const shoulder = {at:new V(0,.13,s*.12),way:new V(0,0,s),along:.042,across:.031}
    const heel = {at:new V(-.02,-.241,s*.059),way:new V(0,-1,s*.37),along:.037,across:.028}
    return {s,wing,tip,foot,shoulder,heel}
  })
  const suit = new Sculpt(ctx,body,'Hood and bib',false,coat)
  suit.loft([
    [-.192,-.292,0,.009,.019],[-.129,-.269,0,.042,.051],[-.04,-.238,0,.074,.083],
    [-.014,-.181,0,.126,.116],[0,-.075,0,.157,.134],[0,.024,0,.155,.136],
    [.011,.117,0,.135,.122],[.017,.159,0,.116,.108],[.018,.201,0,.098,.094],
    [.022,.241,0,.099,.098],[.029,.284,0,.096,.091],[.03,.32,0,.083,.081],
    [.031,.352,0,.063,.064],[.032,.371,0,.037,.04],[.032,.38,0,.009,.01],
  ],p => {
    const front = smooth(p.x+.012-Math.max(0,p.y-.085)*.55,-.023,.023)
    const bib = smooth(.194-.047*(p.z/.106)**2-p.y,-.014,.014)
    // Keep the bib inside the flipper roots, even on the phone's wider facets.
    const shoulder = smooth(p.y,.046,.105)*smooth(Math.abs(p.z),.079,.11)
    return mix(night,snow,front*bib*(1-shoulder))
  },{grain:.08,rings:17,nearRings:ctx.mobile ? 33 : 17,steps:ctx.mobile ? 2 : 3,
    fixedUp:[-1,0,0],sockets:limbs.flatMap(l=>[l.shoulder,l.heel])})
  suit.over(fixed(root,head)).loft([[.098,.288,0,.026,.031],[.139,.29,0,.018,.024],
    [.176,.289,0,.011,.014],[.191,.284,0,.004]],
  (_,top,side,t) => mix(night,horn,smooth(t,.56,1)*(.65-.31*top+.04*side)),{grain:.08,rings:8})
  suit.over(fixed(root,jaw)).loft([[.097,.271,0,.009,.019],[.151,.272,0,.008,.016],
    [.184,.276,0,.004,.009]],0xb86748,{grain:.08,rings:7,near:true})
  const glass = new Sculpt(ctx,eyes,'Pupils',true)
  for (const {s,wing,tip,foot,shoulder,heel} of limbs) {
    // Set the shallow cap into the slant of the cheek. Only the dark
    // lens blinks. Its pale border belongs to the feathers below.
    glass.loft([[.005,0,s*.066,.009],[.005,0,s*.073,.015],[.005,0,s*.078,.014],
      [.005,0,s*.081,.005]],p => {
      p.z -= s*(.49*(p.x-.005)+.23*p.y)
      return night
    },{axis:[1,0,0],rings:10,steps:2,near:true})
    suit.over(strand(root,coat,[
      {bone:wing,at:shoulder.at,way:shoulder.way,soft:.029},
      {bone:tip,at:new V(-.036,-.007,s*.159),way:new V(-.17,-1,0),soft:.073},
    ])).limb(shoulder,[
      [.002,.129,s*.134,.034,.015],[-.009,.067,s*.152,.063,.019],
      [-.032,.004,s*.158,.064,.017],[-.059,-.053,s*.16,.052,.013],
      [-.085,-.104,s*.16,.029,.009],[-.101,-.13,s*.155,.006,.004],
    ],(_,top,flank,t)=>mix(night,snow,smooth(-top-.36*s*flank,.64,1)*smooth(t,0,.29)),{rings:9,steps:2,grain:.08})
    suit.over(fixed(root,foot)).limb(heel,[
      [-.022,-.267,s*.058,.026,.027],[-.014,-.294,s*.062,.019,.033],
      [.038,-.305,s*.073,.014,.043],[.111,-.312,s*.084,.006,.039],
    ],(p,_,side,t)=>{
      p.x -= .014*t*t*(1-Math.cos(side*7))
      return mix(horn,color(0xffad83),t)
    },{rings:7,steps:1,grain:.08})
  }
  glass.finish()
  suit.finish(false,({attributes:{position,uv}}) => {
    // Measure the ring in the cheek plane. A separate V offset keeps
    // these coordinates separate from the other animals in the batch.
    for (let i=0;i<uv.count;i++) {
      const y = position.getY(i)-.294
      uv.setXY(i,1.12*(position.getX(i)-.07)+.11*y,y-4)
    }
  })
  return { root, model: {
    length:.70, stand:STAND, nose, halfExtents:new V(.225,.39,.21),
    pose(p) {
      const prone = unit(p.prone), call = unit(p.display)*(1-prone)
      const gait = unit(p.gait)*(1-smooth(prone,0,.5))
      // One step per 16 cm, measured from the distance along the file. Transfer weight before lifting a foot.
      const stride = p.stride*.5, rock = Math.sin(stride*2*Math.PI)*gait
      const angle = Math.PI/2*prone
      body.rotation.set(.115*rock,0,-angle)
      body.position.set(0,.012*rock*rock,.022*rock)
      // The last feathers point back and down at rest. Fold them
      // toward the feet as the bib lands so they trail the spine.
      tail.rotation.z = 1.04*prone-.08*gait
      neck.spread(-.91*signed(p.headYaw),1.42*prone+1.03*call-signed(p.headPitch)*.8,
        .37*signed(p.headRoll)-.105*rock)
      throat.position.y = .092+.023*call
      eyes.scale.y = 1-.97*unit(p.blink)
      jaw.rotation.z = -.35*unit(p.bill)
      // Follow the lower outline from the webbed toes to the broadest part of the bib.
      // The two feet push at different angles, so either one can be the last to leave the ice.
      const sin = Math.sin(angle), cos = Math.cos(angle)
      let depth = Math.max(.157*sin+.075*cos, .112*sin+.181*cos)
      for (const {s,wing,tip,foot} of limbs) {
        const phase = stride+(s>0 ? 0 : .5), u = phase-Math.floor(phase)
        const flight = Math.max(0,2*u-1)
        const reach = u < .5 ? .08-.32*u : -.08+.16*smooth(flight,0,1)
        const high = Math.sin(Math.PI*flight)
        if (gait) {
          // The sole travels back precisely as far as the body travels forward through stance.
          foot.quaternion.copy(body.quaternion).invert()
          foot.position.set(ANKLE.x+gait*reach,ANKLE.y+.042*high*gait,s*.058)
            .sub(body.position).applyQuaternion(foot.quaternion)
        } else {
          foot.position.set(ANKLE.x,ANKLE.y,s*.058)
          foot.rotation.set(0,0,-1.48*prone+s*.42*prone*unit(p.kick)*Math.sin(p.kickPhase))
          const toe = angle-foot.rotation.z
          depth = Math.max(depth,-ANKLE.y*cos+ANKLE.x*sin+.131*Math.sin(toe)+.068*Math.cos(toe))
        }
        const spread = Math.max(unit(p.flipperSpread),.66*call)
        // Turn each blade flat before the belly meets the ice, with the tip trailing behind.
        const stroke = signed(p.flap)
        const sweep = (1-prone)*spread*1.15 + prone*(.07+.47*spread)
        const roll = (1-prone)*(-stroke*.82) + prone*(1.25-.34*stroke)
        wing.rotation.set(-s*sweep,s*roll,-.12*s*rock)
        tip.rotation.set(s*.14*spread,s*.15*stroke,-.08*call)
      }
      if (prone && !gait) body.position.y = depth-STAND
      if (p.bankPitch || p.bankRoll) {
        const pitch = p.bankPitch ?? 0, roll = p.bankRoll ?? 0
        // The soles follow the whole bank. Lean a little uphill on the
        // ankles, then take the full slope as the bib comes down.
        bank.setFromEuler(angles.set(roll,0,pitch,'YZX'))
        const grade = 2 * Math.acos(Math.min(1, bank.w))
        lean.identity().slerp(bank, Math.min(.35, MAX_LEAN / grade))
        // Inverse of the lean in the throat's frame. Keep the peer,
        // bow and counterturn against the waddle.
        lean.slerp(bank.invert(), smooth(prone,0,1))
        placeOf(throat,root,point,parent)
        correction.copy(lean).multiply(parent).premultiply(parent.invert())
        limitTurn(head.quaternion.premultiply(correction),HEAD_LIMIT)
        if (prone < 1) {
          // Turn the torso about the ankle line. Give the feet the
          // inverse turn in body space, preserving the step and kick.
          lean.invert().premultiply(bank)
          parent.copy(body.quaternion).invert()
          point.copy(ANKLE).sub(body.position).applyQuaternion(parent)
          parent.multiply(lean).multiply(body.quaternion).invert()
          for (const {foot} of limbs) {
            foot.position.sub(point).applyQuaternion(parent).add(point)
            foot.quaternion.premultiply(parent)
          }
          body.position.sub(ANKLE).applyQuaternion(lean).add(ANKLE)
          body.quaternion.premultiply(lean)
        }
        // The holder lifts vertically. Centre both soles on the sampled
        // ground point even when the normal points down the hill.
        body.position.add(point.set(0,-STAND,0).applyQuaternion(bank))
        body.position.y += STAND
      }
    },
  } }
}
