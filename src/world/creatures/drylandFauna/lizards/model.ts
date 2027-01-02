import * as T from 'three/webgpu'
import { fract, normalView, positionViewDirection, smoothstep, uv, vec2, vec3 } from 'three/tsl'
import { animalOutput } from '../../../../fx/post/animalHistory'
import { lampsAsPainted } from '../../../../vehicles/effects/lampDarkGround'
import { nightVisNode } from '../../../terrain/bioGlow'
import { useAnimalLight } from '../../worldFauna/coatLight'
import { color, joint, mix, scenery, Sculpt, sides, smooth, type Coat, type Ground } from '../../worldFauna/sculpt'
import { fixed, strand } from '../../worldFauna/skin'
import { dark, eyes, leg, milk, onSand, paw, skeleton, socket, V } from '../models/skeleton'
import type { Pose } from './motion'
import { PoseFade } from '../../fade'
import type { Handling } from './surf'
import { boardPose } from './boardPose'
import { placeOf } from '../../chain'
import { ease } from './motion'

import type { Resident } from './company'

/** Staggered enamel scales follow the loft round each muscle. Suppress
 * subpixel scales before they can sparkle in a moving phone picture. */
export function scales(mobile: boolean) {
  function paint(roughness: number) {
    const mat = scenery(new T.MeshStandardNodeMaterial({ vertexColors:true, roughness }),mobile)
    mat.outputNode = animalOutput
    useAnimalLight(lampsAsPainted(mat))
    return mat
  }
  const fur = paint(.52), polished = paint(.18)
  fur.name = 'Basilisk scales'
  polished.name = 'Basilisk cornea'
  const grid = uv().mul(vec2(5,8))
  const cell = fract(vec2(grid.x.add(grid.y.floor().mul(.5)),grid.y)).sub(.5)
  const enamel = smoothstep(.21,.47,cell.length()).oneMinus()
    .mul(smoothstep(.18,.65,grid.fwidth().length()).oneMinus())
  const angle = normalView.dot(positionViewDirection).abs()
  const edge = angle.oneMinus().pow(3)
  fur.colorNode = vec3(.88).add(enamel.mul(.24)).add(vec3(.02,.32,.45).mul(edge).mul(nightVisNode.oneMinus()))
  fur.roughnessNode = enamel.mul(-.23).add(.61)
  // A thin self-lit edge breaks into dots below a pixel. Spread the faint
  // night reflection over the flank and drop it on unresolved scales.
  const resolved = smoothstep(.12,.45,angle.fwidth()).oneMinus()
  fur.emissiveNode = vec3(.0025,.009,.007).mul(angle.oneMinus()).mul(resolved).mul(nightVisNode)
  return { fur,polished,dispose() { fur.dispose(); polished.dispose() } }
}

// The whip doubles back down the inside of the sling. Headings are
// cumulative in the frame of the weave, so the last link comes to
// rest by the cheek, with room for folded toes inside the turn.
const sleepers=[
  {side:1,turn:.89,shoulder:.39,trail:[.50,1.54,2.56,3.05,3.21,3.36,3.66]},
  {side:-1,turn:.72,shoulder:.22,trail:[.38,1.41,2.42,3.08,3.44,3.74,4.05]},
  {side:1,turn:.68,shoulder:.24,trail:[.41,1.15,2.19,3.05,3.24,3.43,3.58]},
  {side:-1,turn:1.02,shoulder:.43,trail:[.58,1.61,2.39,2.94,3.19,3.35,3.67]},
]

export function basilisk(root: T.Group, rider=false) {
  const frame = skeleton(root), hip = joint(frame,'hips',0,7)
  const ribs = joint(hip,'ribs',10), neck = joint(ribs,'neck',10,1)
  const head = joint(neck,'head',5,2), jaw = joint(head,'pebble grip',10.9,-1.55)
  const chin=joint(head,'lower jaw',1,-.8)
  const fan=joint(head,'throat fan',0,-2)
  const tail: T.Group[] = []
  for (let i=0;i<7;i++) tail.push(joint(tail[i-1] ?? hip,'whip '+i,i ? -7.6 : -2))
  const legs = sides.flatMap(s => [
    leg(frame,hip,false,s,V(0,-.8,3*s),V(-5,-12,9*s),11,11.5,1.35),
    leg(frame,ribs,true,s,V(6,0,s*3),V(18,-4,s*8),6.1,6.7,.94),
  ])
  let blink: ReturnType<typeof eyes>
  function* sculpt(coat: Coat, morph: Resident['coat']) {
    const sockets = legs.map(l => l.fore ? socket(l,16,5,3.2,1.6,1.4) : socket(l,0,4.7,3.4,2.3,1.9))
    const spine = strand(frame,hip,[
      { bone:ribs,at:V(9),way:V(1),soft:6 },
      { bone:neck,at:V(20),way:V(1),soft:3.7 },
      { bone:head,at:V(24.5),way:V(1),soft:2.4 },
    ])
    const skin = strand(frame,spine,tail.map((bone,i)=>({bone,at:V(-2-i*7.6),way:V(-1),soft:i ? 5 : 2.8})))
    const body = new Sculpt(coat,frame,'scales',false,skin)
    const gold = color(morph.stripe), back = color(morph.back), collar = color(morph.collar)
    body.loft([
      [-56,7,0,.04],[-49,7,0,.55],[-42,7,0,.84],[-35,7,0,1.19],[-28,7,0,1.55],
      [-21,7,0,1.88],[-15,7,0,2.15],[-10,7,0,2.58],[-6,7,0,3.16],
      [-3,7,0,3.89,4],[0,7,0,4.2,4.6],[3,7,0,3.82,4],[6,7,0,3.45,3.8],
      [10,7,0,4.03,4.3],[14,7,0,4.34,4.6],[17,7.5,0,3.89,4.3],
      [19,8,0,3.54,3.7],[21,8.5,0,3.2,3.22],[23,9,0,3.15,3.16],
      [25,10,0,3.74,4],[27,10,0,4.2,4.4],[29,10,0,3.85,4.1],
      [31,9.8,0,3.15,3.28],[33,9.7,0,2.2,2.6],[34.6,9.7,0,1.42,1.74],[35,9.7,0,.08],
    ],(p,h) => {
      const band = Math.cos(p.x*(p.x<0 ? .95 : 1.42)+h*2)
      let tint = mix(back,gold,.29+band*.27+.37*smooth(h,.54,.94))
      if (p.x>17 && p.x<24) tint = p.x<19 || p.x>22.5 ? dark : collar
      else if (p.x<18) {
        tint = mix(tint,gold,.96*smooth(.22-Math.abs(h-.29),0,.16))
        const spot=Math.cos(p.x*2.5)+Math.cos((h-.07)*15)
        tint = mix(tint,milk,smooth(spot,1.32,1.93))
      }
      else if (p.x<31) tint = mix(tint,dark,smooth(.38-Math.abs(h-.19),0,.27))
      return mix(tint,milk,smooth(-h,.22,.75))
    },{ sockets,rings:14,nearRings:20,steps:3,fixedUp:[0,1,0],grain:.062 })
    yield
    for (const [i,l] of legs.entries()) {
      yield
      const {x,y,z} = l.foot
      paw(body,spine,l,sockets[i],l.fore ? 1.38 : 2.4,l.fore ? 1.75 : 2.8,back,gold)
      body.over(fixed(frame,l.paw))
      for (let j=-2;j<=2;j++) {
        const end = x+(l.fore ? 5 : 9)-Math.abs(j)*1.14
        body.loft([[x+.6,y+.43,z,.45],[x+2,y+.38,z+.49*j,.35],[end-.6,y+.23,z+1.39*j,.22],
          [end,y+.1,z+1.54*j,.04]],gold,{near:true,rings:5,steps:1})
        if (!l.fore) for (const side of sides) body.loft([[x+2,y+.34,z+.47*j,.14],
          [end-1.5,y+.24,z+j*1.14+side*.36,.1,.27],[end-.7,y+.15,z+j*1.39,.01]],milk,{near:'only',rings:5,steps:1})
      }
    }
    yield
    body.over(fixed(frame,head))
    // Swept casque, a fluted throat fan, and a dark seam curling up at the cheek.
    body.loft([[18.3,19,0,.04],[21,17.4,0,1.47,.56],[24,15.1,0,2.5,1.31],
      [27,13,0,2.52,2.2],[30,12,0,.18]],(_,h)=>mix(collar,gold,smooth(h,.46,.91)),{rings:12,grain:.05})
    // The lower jaw nests in the snout. The dark roof of the moving
    // part shows only when the throat opens in a yawn.
    body.over(fixed(frame,chin))
    body.loft([[26,8.1,0,.1],[28,7.41,0,1.16,3.43],[31,7.65,0,1.06,2.96],
      [33,8.18,0,.71,2.31],[34.65,8.74,0,.52,1.34],[34.9,8.82,0,.04]],
      (_,h)=>mix(milk,dark,smooth(h,-.1,.56)),{rings:10,steps:2})
    body.over(fixed(frame,fan))
    body.loft([[21,6,0,.12],[24,5.4,0,3.7,.49],[26,5.86,0,2.63,1.33],[30,7.2,0,.26]],
      (p,h)=>mix(collar,gold,.44+.25*Math.sin(p.x*3)-.26*h),{rings:10,grain:.058})
    body.over(fixed(frame,head))
    for (const s of sides) {
      body.loft([[25,12.2,3*s,.21],[27,13,3.6*s,.87],[29,12.9,3.7*s,.67],[31,11.7,3*s,.16]],gold,{rings:9})
      body.loft([[26,9.1,4.1*s,.05],[29,8.54,3.85*s,.16],[32,8.71,2.82*s,.14],
        [34.5,9,1.55*s,.07]],dark,{near:true,rings:6})
      body.oval([33.1,10.65,s*2.24],[.49,.25,.19],dark,-.17,7,true)
    }
    body.finish()
    blink = eyes(coat,frame,head,3.28,1,4,1.69,color(0xffab22))
  }
  const fade=new PoseFade([hip,ribs,neck,head,...tail],[hip.position])
  const contact=rider ? boardPose(root,frame,head) : undefined
  const shoulder=V(), palm=V()
  function beneath(floor:NonNullable<Pose['palmGround']>,cm:number,x:number,y:number,z:number) {
    palm.set(x,y,z).multiplyScalar(cm).applyQuaternion(frame.quaternion)
    return floor(palm.x,palm.z)-palm.y
  }
  const base=V(), link=V(), offset=V(), axis=V()
  const fromHip=new T.Quaternion(), chain=new T.Quaternion()
  // When the chest follows the ramp, the thin end of the tail may
  // still be over level sand. Bend at its root, retaining the sideways
  // swing and the spacing of the joints. Work in the level heading frame.
  function clearSand(p:Pose,ground:Ground) {
    const cm=frame.scale.x*root.scale.x, c=Math.cos(p.yaw), s=Math.sin(p.yaw)
    fromHip.multiplyQuaternions(frame.quaternion,hip.quaternion)
    base.copy(hip.position).applyQuaternion(frame.quaternion)
      .add(link.copy(tail[0].position).applyQuaternion(fromHip)).multiplyScalar(cm)
    chain.copy(fromHip)
    offset.set(0,0,0)
    let lift=0
    for (let i=0;i<tail.length;i++) {
      chain.multiply(tail[i].quaternion)
      // Include the taper beyond the last joint, down to the tip.
      offset.add(link.set(i+1<tail.length ? tail[i+1].position.x : -8.4,0,0).applyQuaternion(chain).multiplyScalar(cm))
      const back=-offset.x, height=offset.y
      if (back<=0) continue
      const reach=Math.hypot(back,height), angle=Math.atan2(height,back)
      const z=base.z+offset.z
      for (let pass=0;pass<3;pass++) {
        const x=base.x-reach*Math.cos(angle+lift)
        const sand=ground(p.x+c*x+s*z,p.z-s*x+c*z)
        const need=sand-root.position.y-base.y+cm*(.24+.4*(tail.length-1-i))
        if (need<=reach*Math.sin(angle+lift)) break
        lift=Math.asin(Math.min(1,need/reach))-angle
      }
    }
    if (lift>0) {
      axis.set(0,0,1).applyQuaternion(fromHip.invert())
      tail[0].quaternion.premultiply(chain.setFromAxisAngle(axis,-lift))
    }
  }
  function pose(p: Pose, handling?:Handling, t?:number, ground?:Ground) {
    onSand(frame,p)
    const {hold=0,ride=0,turn=0,grip=0,seated=0}=handling??{}
    // Construction and covered poses never become the previous visible pose.
    if (t!==undefined) fade.begin(t,ride ? 'carve' : grip ? 'lift' : p.curl ? 'sleep' : p.climb ? 'climb' : 'ground')
    const { phase, bob, tilt, joy, curl } = p
    const nap=sleepers[p.bed], side=nap.side, bend=side*curl
    const rest=p.rest*(1-curl)
    const up=ease(hold/.54), lean=Math.max(-1,Math.min(1,turn))
    const run=p.run*(1-ride),rise=p.rise+(1-p.rise)*up
    const crouch=grip*(1-up)*(1-ride)
    const pitch=p.grips ? p.pitch+(p.grips.angle-p.pitch)*p.climb : p.pitch+p.climb*1.22+(1.2-p.pitch)*up+(.89-p.pitch-.12*Math.abs(lean))*ride+.77*crouch+.29*seated
    const glance=p.glance+ride*(1.2-.19*lean)
    const swing = Math.sin(phase)*run
    hip.position.x=-4.6*curl
    hip.position.z=-5.4*bend
    hip.position.y = .88*curl+(6+9*rise)+bob+run*1.13*Math.abs(swing)+ride*(9.3-2.9*Math.abs(lean))+1.9*crouch-8.1*seated
    // Let the belly take the weight. Keep the small breath in the
    // throat without lifting the back off the rock on every inhale.
    if (p.grips) hip.position.y+=(6.7-hip.position.y)*p.climb
    hip.position.y+=(4.23-hip.position.y)*rest
    const scoop=up*(1-ease((hold-.47)/.25))
    hip.rotation.set(p.lean+.37*lean+.32*scoop+.2*crouch,.19*swing*(1-up)-.17*lean,pitch,handling ? 'YXZ' : 'YZX')
    hip.rotation.y+=.14*bend
    ribs.rotation.y = -.32*swing*(1-up)+.15*glance-nap.shoulder*bend
    ribs.rotation.z=.065*curl
    neck.rotation.set(tilt*.32-.42*scoop,.27*glance,-pitch*.48-.71*up-.44*scoop,'YZX')
    head.rotation.set(tilt-.21*lean,.58*glance+.12*swing*(1-up),.08-pitch*.48+.04*bob+.9*up+.44*scoop,'YZX')
    neck.rotation.y-=.46*nap.turn*bend
    neck.rotation.z-=.22*curl
    head.rotation.y-=.72*nap.turn*bend
    head.rotation.z-=.14*curl
    head.rotation.x+=.23*bend
    // At rest the wrists slip sideways and the chin drops between
    // them. A push-up opens the collar while both hands stay put.
    if (p.grips) {
      neck.rotation.z+=.39*pitch*p.climb
      head.rotation.z+=.32*pitch*p.climb
    }
    neck.rotation.z+=.23*p.scan+.16*p.stretch-.28*rest
    if (p.inBed || p.grips) neck.rotation.z+=.16*rest
    head.rotation.z+=.15*p.scan+.19*p.stretch-.058*rest
    chin.rotation.z=-.62*p.stretch
    fan.scale.set(1,1-.56*rest-.27*p.stretch+.51*p.press,1+3.75*p.press)
    const peek=ease((Math.sin(p.restPhase*.47+nap.turn)-.9)*10)
    blink(Math.max(curl*(1-.84*p.peek),1-Math.abs(p.blink)*17,(.59-.5*peek)*rest,.76*p.stretch))
    // Pass the tip round the outside of the inner stone knob before
    // folding it back under the chin. At dawn this unwinds in reverse.
    const over=p.inBed ? 1-ease(curl/.7) : p.grips?.over ?? 0
    const aside=(p.bed<2 ? 1 : -1)*.14*over
    // The long tip sweeps across the binding as the hips turn. Lift
    // from the root first, then settle it inside the raised edge.
    const tuck=p.inBed ? ease(curl/.16)*ease((.95-curl)/.58) : 0
    for (const [i,b] of tail.entries()) {
      b.rotation.z = i ? (i===2 ? -.047 : 0) : -pitch+(.11-run*.09)*(1-rise)-.1*rise
      if (p.grips) {
        const tilt=p.grips.trail(i)-(i ? p.grips.trail(i-1) : pitch)
        b.rotation.z+=(tilt-b.rotation.z)*p.climb
      }
      b.rotation.z+=((i===0 ? -.17 : i===1 ? .062 : i===2 ? .047 : i===5 ? -.075 : 0))*curl
      // Follow the taper of the tail to keep the tip on the stone.
      const low=i===0 ? .17-pitch : i===1 ? -.087 : i===2 ? -.029 : i===3 ? -.011 : 0
      b.rotation.z+=(low-b.rotation.z)*rest
      b.rotation.z-=over*(i<2 ? .065 : i<4 ? .06 : .095)
      if (i<2) b.rotation.z-=tuck*(p.bed===2 ? .185 : .095)
      const turn=nap.trail[i]-(i ? nap.trail[i-1] : .14)
      b.rotation.y = turn*bend+(i<3 ? aside : 0)+.25*p.flick*Math.sin(phase*.47-i*.63)+(1-p.curl)*(.065+.21*run+.19*joy)*(Math.sin(phase-i*.86)*run+Math.sin(p.restPhase-i*.86)*(1-run))
    }
    if (t!==undefined) fade.carry()
    if (contact && handling?.board) contact.fit(p,handling,handling.board)
    if (ground && (!p.onStone || p.palmGround) && !curl && !p.climb && ride<1) clearSand(p,ground)
    if (contact && ride) contact.balance(hip,tail,ride,lean)
    for (const l of legs) {
      const legPhase = l.side*(l.fore ? -1 : 1)
      const lift = (1-legPhase*Math.cos(phase))*.5*run
      const step = -legPhase*swing
      const reach=!l.fore && l.side>0 ? p.stretch : 0
      let x=l.fore ? (l.foot.x+step*5+8.1*p.stretch-3.1*rest-1.7*p.scan)*(1-rise)+(16+step*3)*rise
        : l.foot.x+step*10-11.7*reach
      let y=l.fore ? lift*5+26*rise : lift*(5+8*rise)
      let z=l.fore ? (l.foot.z+l.side*(5.5*rest-2.8*p.scan))*(1-rise)+8*l.side*rise
        : l.foot.z+l.side*(6.1*rest-3*reach)
      let wrist=l.fore ? -lift*.51*(1-rise)-.84*rise+.11*rest : .073*rest-lift*.51
      let yaw=-l.side*(l.fore ? .87*rest : .96*rest+2.16*reach)
      let pole=l.fore ? .92+.08*rise : .92, under=(l.fore ? .27 : .24)*rest
      if (p.grips) {
        const g=p.grips.grip(l.side,l.fore), k=p.climb
        // Bend in the frame of the climbing body. A horizontal pole
        // can line up with a steep reach and flip the elbow over.
        const spread=1.45/Math.max(.35,Math.cos(pitch))
        const along=(l.fore ? 1 : -1)*Math.tan(pitch)
        l.plant(x+(g.x-x)*k,y+(g.y-y)*k,z+(g.z-z)*k,wrist+(g.slope-wrist)*k,
          yaw+(g.yaw-yaw)*k,pole+(spread-pole)*k,under+(along-under)*k)
      } else if (curl) {
        // Fold from the splayed resting feet, including the knees and
        // soles. The outside hind foot drapes over the high strand.
        const out=l.side===-side
        const hang=out && !l.fore
        const size=root.scale.x
        const px=l.fore ? (out ? 13 : 11) : (hang ? -1 : -2)
        const pz=l.side*(hang ? 23.6/size : l.fore ? out ? 11 : 4.2 : 2.4)
        const py=hang ? 5.3/size : 1.1+.62*Number(l.fore)
        l.plant(x+(px-x)*curl,y+(py-y)*curl,z+(pz-z)*curl,
          wrist+((hang ? -.89 : 0)-wrist)*curl,yaw+(l.side*(hang ? -1.53 : .47)-yaw)*curl,
          pole+(.86-pole)*curl,under+((hang ? -.84 : -.16)-under)*curl)
      } else if (l.fore) {
        // A running palm can land beyond the plane fitted to the feet.
        // Lift it vertically in world space before solving the elbow.
        const floor=p.palmGround
        if (floor && !ride && !hold) {
          const cm=frame.scale.x*root.scale.x, c=Math.cos(wrist), s=Math.sin(wrist)
          // The middle finger reaches 5 cm. The two outer fingers
          // straddle a ridge even when the palm itself is clear.
          const gap=Math.max(beneath(floor,cm,x,y,z),beneath(floor,cm,x+5*c,y+5*s,z),
            beneath(floor,cm,x+2.72*c,y+2.72*s,z-3.08),beneath(floor,cm,x+2.72*c,y+2.72*s,z+3.08))-p.y
          if (gap>0) {
            const dy=gap/(cm*Math.hypot(1,p.slopeX,p.slopeZ))
            x+=dy*p.slopeX
            y+=dy
            z+=dy*p.slopeZ
          }
        }
        // The grip starts while the arms are still balancing. Reach
        // from that pose, not from the feet of a walking lizard.
        if (ride) {
          placeOf(l.arm,frame,shoulder)
          const lift=lean*l.side
          x+=(shoulder.x+1.2-l.side*2+5*seated-x)*ride
          y+=(shoulder.y+.6+4.4*lift-7*seated-y)*ride
          z+=(shoulder.z+l.side*(10.9-5*seated)-z)*ride
          wrist+=(.25*lift-wrist)*ride
          yaw+=(-1.44*l.side-yaw)*ride
          pole+=(.52-pole)*ride
          under+=(1-under)*ride
        }
        if (grip && contact && handling?.board) contact.grasp(l,x,y,z,wrist,yaw,pole,under,grip)
        else l.plant(x,y,z,wrist,yaw,pole,under)
      } else if (ride && contact) contact.stand(l,x,l.foot.z,ride,seated)
      else l.plant(x,y,z,wrist,yaw,pole,under)
    }
  }
  return { pose,jaw,frame,sculpt,tailTip:tail[tail.length-1] }
}
