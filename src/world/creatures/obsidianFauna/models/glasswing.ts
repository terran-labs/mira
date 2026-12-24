import * as THREE from 'three/webgpu'
import { Sculpt, color, joint, mix, sides, type Coat } from '../../worldFauna/sculpt'
import { sculptPart } from './emberling'
import type { GlasswingBuilder, GlasswingPose } from './types'

const { lerp } = THREE.MathUtils
const wine = color(0xe0409a), pink = color(0xff65b2)
const shadow = color(0x342e3c), dusk = color(0x3a3440), pearl = color(0x5a5262)
const down = color(0x68636a), ink = color(0x201d29)

// Each cross section runs from the spar to the scalloped hem and back
// underneath. Span, leading edge and trailing edge are in the flight frame.
const span = [.052, .392, .755, 1.6]
const spar = [.139,.026,.174,-.168]
const hem = [-.487,-.279,-.185,-.184]

function sail(s: Sculpt, panel: number, side: number, d: number, variant: number) {
  const length = span[panel+1]-span[panel]
  const outer = panel === 2
  const veins = d === 2 ? 1 : d ? (outer ? 2 : 1) : (outer ? 4 : 3)
  const rings = d === 2 ? 8 : 8*veins+4
  const sections = d === 2 ? 2 : d ? (outer ? 4 : 3) : (outer ? 8 : 5)
  const start = panel ? -.013 : 0, end = length + (outer ? 0 : .013)
  const rows = Array.from({length:sections+1}, (_,i) => [0,0,side*lerp(start,end,i/sections),.006,.2])
  const edge = (t:number) => lerp(spar[panel],spar[panel+1],t) + (outer ? .065 : .01)*Math.sin(Math.PI*t)
  // Place paired colour samples on either side of each vein. The samples
  // converge at the wrist, keeping a fine line even on a very broad chord.
  s.loft(rows, (p,h,f) => {
    const t = THREE.MathUtils.clamp(side*p.z/length,0,1)
    const index = Math.round((.5+Math.asin(THREE.MathUtils.clamp(f*side,-1,1))/Math.PI)*rings/2)
    const lane = Math.floor((index-1)/4), k = (index-1)%4
    const front = edge(t)
    const arc = Math.sin(t*Math.PI)
    const back = lerp(hem[panel],hem[panel+1],t) + .037*arc - .009*Math.sin(4*Math.PI*t)
    let u = index/(rings/2)
    const vein = d === 2 ? index === 2 : lane < veins && (k === 1 || k === 2)
    if (d < 2 && index > 0 && index < rings/2) {
      const fan = panel === 1 ? 1-t : outer ? t : .8
      const centre = (lane+.5)/veins
      const offset = k === 0 ? -.22 : k === 3 ? .22 : k === 1 ? -.048 : .048
      u = lane === veins ? .97 : .027 + (.58+.34*fan)*(centre+offset/veins)
    }
    p.x = lerp(front,back,u)
    // Give the film two skins and a convex section. The ends of the arch
    // flatten at every joint, so changing billow cannot pull seams apart.
    p.y = (h >= 0 ? 1 : -1)*(.004+.003*Math.sin(u*Math.PI)) +
      (back-front)*-.115*Math.sin(u*Math.PI)*arc
    if (index === 0 || index === rings/2) p.y = 0
    const film = mix(dusk,pearl,.14+.78*u+.08*Math.sin(7*t+variant))
    if (index && !vein) return film
    // Far off a vein is as wide as the triangles beside it, so it carries only the share of colour the fine
    // veins have up close. At full strength the whole wing turned pink with distance.
    return mix(film,mix(wine,pink,.23+.21*Math.cos(variant+4*t+u)),[1,.86,index ? .6 : .86][d])
  }, {rings,steps:1,axis:[-side,0,0]})
  if (d === 2) return
  const bone = rows.map((r,i) => {
    const t = i/sections
    return [edge(t)-.004,0,r[2],lerp([.026,.021,.016][panel],[.021,.016,.004][panel],t)]
  })
  s.loft(bone, (p,h,f,t) => f*side < -.29 ? wine : mix(shadow,down,h*.48+.35),
    {rings:d ? 5 : 8,steps:1,axis:[-side,0,0]})
  if (panel === 1 && !d) for (let i = -1; i <= 1; i++) {
    const z = side*length
    s.tube([[.153,0,z,.009],[.199,.007,z+side*i*.021,.008],
      [.227-.014*Math.abs(i),-.01,z+side*i*.033,.004]],pearl,6,1)
  }
}

function wing(ctx: Coat, trunk: THREE.Group, side: number, variant: number) {
  const bones = ['Upper wing','Forewing','Flight finger'].map((name,i) => {
    const panel = joint(trunk,name)
    panel.matrixAutoUpdate = false
    sculptPart(ctx,panel,name+' membrane',(s,d) => sail(s,i,side,d,variant))
    return panel
  })
  // Keep a common chord axis through all three panels. Only the span axis
  // bends and sweeps, so the entire trailing edge meets at each hinge.
  const foldedY = [.015,.134,-.296,.126], foldedZ = [.052,.14,.155,.093]
  const cloakY = [.015,-.116,.085,-.042], cloakZ = [.052,.153,.156,.064]
  const sweep = [0,-.078,-.188,-.032], foldedX = [0,.024,-.025,-.245]
  return (p: GlasswingPose) => {
    const open = p.spread*(1-p.hang)
    let x = 0, y = .015, z = span[0]
    for (let i = 0; i < 3; i++) {
      const j = i+1, length = span[j]-span[i]
      const angle = p.dihedral + p.flap*(.89-i*.23) + p.billow*(.19-.17*i)
      const dx = lerp(lerp(foldedX[j],i === 2 ? .42 : .012,p.hang),sweep[j]*p.flex,open)-x
      const dy = lerp(lerp(foldedY[j],cloakY[j],p.hang)-y,length*Math.sin(angle),open)
      const dz = lerp(lerp(foldedZ[j],cloakZ[j],p.hang)-z,length*Math.cos(angle),open)
      const inv = 1/Math.max(.001,Math.hypot(dy,dz))
      const rise = .66+.64*p.billow
      bones[i].matrix.set(
        1, 0, side*dx/length, x,
        0, dz*inv*rise, side*dy/length, y,
        0, -side*dy*inv*rise, dz/length, side*z,
        0,0,0,1)
      bones[i].matrixWorldNeedsUpdate = true
      x += dx
      y += dy
      z += dz
    }
  }
}


// Legs pivot about the hip. When hanging, turn the whole body about the
// captured ankle midpoint rather than swinging the feet through the perch.
const hip = -.145, limb = Math.hypot(.065,.31)
export const glasswing: GlasswingBuilder = (ctx,root,variant) => {
  const body = joint(root,'Glasswing')
  const neck = joint(body,'Ruff',.126,.018)
  const head = joint(body,'Head')
  const eyes = joint(head,'Eyes',.032,.011)
  const nose = joint(head,'Beak tip',.412,-.019)
  const jaw = joint(head,'Mandible',.042,-.026)
  const tail = joint(body,'Tail',-.176)
  const perch = new THREE.Vector3(-.21,-.31,0)
  const wings = sides.map(side => wing(ctx,body,side,variant))

  sculptPart(ctx,body,'Flight muscles',(s,d) => {
    const rows = [[-.225,.005,0,.014],[-.158,0,0,.06,.057],[-.052,-.012,0,.088,.078],
      [.062,-.017,0,.104,.089],[.151,.006,0,.076,.069],[.194,.023,0,.019]]
    s.loft(d === 2 ? rows.filter((_,i) => i !== 1) : rows,
      (p,h,f) => mix(mix(shadow,pearl,h),down,-h+.13*Math.cos(12*p.x+5*f)),
      {rings:[12,8,4][d],steps:d ? 1 : 2,coat:d ? 0 : .009})
  })
  sculptPart(ctx,neck,'Neck down',(s,d) => {
    const rows = [[-.024,0,0,.059],[.09,-.006,0,.049],[.2,.012,0,.047],[.251,0,0,.038]]
    s.loft(d === 2 ? [rows[0],rows[3]] : rows, (p,h) => mix(down,shadow,.53+.43*h),
      {rings:[9,6,4][d],steps:d ? 1 : 2,coat:d ? 0 : .007})
  })
  sculptPart(ctx,head,'Sail crest and bill',(s,d) => {
    const profile = [[-.103,.025,0,.014],[-.065,.016,0,.064,.052],[.002,.006,0,.082,.071],
      [.075,0,0,.057,.053],[.12,-.002,0,.034,.036],[.289,-.012,0,.021,.023],
      [.398,-.016,0,.012,.012],[.412,-.019,0,.005]]
    s.loft(d === 2 ? [profile[0],profile[2],profile[3],profile[5],profile[7]] : profile,
      (p,h,f,t) => p.x > .1 ? mix(ink,pearl,.56+.42*h) : mix(shadow,down,.26-.62*h+.26*Math.abs(f)),
      {rings:[13,8,4][d],steps:d ? 1 : 2})
    const top = .184 + .006*variant
    const sail = [[.037,.038,0,.015,.016],[-.038,.072,0,.054,.03],[-.121,.118,0,.066,.021],
      [-.198,top-.009,0,.047,.012],[-.233,top+.01,0,.021,.008],[-.254,top+.011,0,.004,.004]]
    s.loft(d === 2 ? [sail[0],sail[2],sail[5]] : sail,
      (p,h,f,t) => h < -.56 || t > .82 ? mix(wine,pink,.66*t) : mix(dusk,pearl,t+.14*Math.cos(14*f)),
      {rings:[10,6,4][d],steps:d ? 1 : 2})
    if (!d) for (const side of sides) {
      s.oval([.133,.009,side*.03],[.021,.006,.004],ink,-.05,6)
      s.tube([[-.067,.017,side*.052,.003],[-.018,.036,side*.064,.007],[.034,.038,side*.062,.004]],pearl,6)
    }
  })
  sculptPart(ctx,eyes,'Glossy eyes',(s,d) => {
    for (const side of sides) {
      s.oval([0,0,side*.063],[.028,.027,.012],wine,0,d ? 5 : 8)
      s.oval([.002,0,side*.068],[.024,.024,.015],0x121016,0,d ? 6 : 10)
      if (!d) {
        s.oval([.005,0,side*.079],[.016,.016,.006],0x07060a,0,8)
        s.oval([.011,.01,side*.082],[.005,.005,.004],0xfffbff,0,6)
      }
    }
  },true,1)
  sculptPart(ctx,jaw,'Lower beak',(s,d) => {
    s.loft([[0,0,0,.022,.047],[.082,-.014,0,.018,.031],[.23,-.012,0,.011,.019],[.36,-.001,0,.005,.009]],
      (p,h) => mix(ink,pearl,-h), {rings:d ? 6 : 9,steps:d ? 1 : 2})
  },false,1)
  sculptPart(ctx,tail,'Tail rudder',(s,d) => {
    s.loft([[.012,0,0,.03,.041],[-.103,.012,0,.006,.01]],pearl,{rings:d ? 4 : 8,steps:d ? 1 : 3})
  })

  const feet = sides.map(side => {
    const leg = joint(body,'Leg',hip,0,side*.055)
    const foot = joint(leg,'Ankle',-limb)
    sculptPart(ctx,leg,'Trailing leg',(s,d) => {
      const rows = [[.019,0,0,.041],[-.077,-.01,0,.031],[-.17,.003,0,.019],[-limb-.012,0,0,.014]]
      s.tube(d === 2 ? [rows[0],rows[3]] : rows,(p,h,f,t) => mix(pearl,ink,t),
        [8,5,4][d],d ? 1 : 2)
    })
    sculptPart(ctx,foot,'Gripping toes',(s,d) => {
      if (d) s.tube([[.015,0,0,.019],[-.087,.01,0,.011]],mix(ink,down,.6),4,1)
      else for (let i = -1; i <= 1; i++) {
        s.loft([[.017,0,i*.006,.012],[-.03,-.007,i*.014,.011],[-.069,.004,i*.021,.008],
          [-.093+.01*Math.abs(i),.019,i*.023,.004]],(p,h,f,t) => mix(ink,down,t),{rings:6,steps:1})
      }
    })
    return {leg,foot}
  })

  const forward = new THREE.Vector3(1,0,0), reach = new THREE.Vector3()
  return {
    span:3.2, length:1.35, eyes, nose, perch,
    pose(p,t) {
      const { hang } = p
      const grip = Math.max(p.grip,hang)
      const bend = p.legs*(1-hang)*Math.atan2(.31,.065)
      body.rotation.z = -Math.PI/2*hang
      body.position.set(hip-limb*Math.cos(bend),-limb*Math.sin(bend),0)
        .applyQuaternion(body.quaternion).negate().add(perch).multiplyScalar(Math.max(hang,p.legs*grip))
      for (const {leg,foot} of feet) {
        leg.rotation.z = bend
        foot.rotation.z = -1.48*grip
        foot.scale.x = 1-.57*grip
      }
      for (const poseWing of wings) poseWing(p)
      const tuck = lerp(p.neck,1,hang)
      head.position.set(.374-.112*tuck+.084*hang,lerp(.048+.13*tuck,-.14,hang),.056*hang)
      reach.subVectors(head.position,neck.position)
      neck.scale.x = reach.length()/.25
      neck.quaternion.setFromUnitVectors(forward,reach.normalize())
      // Look back alongside the breast, leaving the crest pointing down.
      head.rotation.set(lerp(p.tilt,.09,hang),-lerp(p.headYaw,3.04,hang),-lerp(p.headPitch,0,hang),'YZX')
      jaw.rotation.z = -.24*p.beak*(1-hang)
      const blink = THREE.MathUtils.smoothstep(Math.sin(1.57*t+variant),.991,1)
      eyes.scale.y = Math.max(.018,1-Math.max(p.sleep,blink))
      tail.rotation.z = -.18*p.flap*(1-hang)
    },
  }
}
