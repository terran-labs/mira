import * as THREE from 'three/webgpu'
import type { LegSpec } from '../../plan'
import type { CreatureRig } from '../../rig'
import { color, joint, mix, sides, type Coat, type Sculpt } from '../../worldFauna/sculpt'
import { part } from './parts'

export interface TortoiseLook {
  reach: number
  yaw: number
  pitch: number
  tuck: number
  blink: number
  bask: number
}

const { lerp } = THREE.MathUtils
const basalt = color(0x2a2632), ash = color(0x635965), slate = color(0x453f50)
const sand = color(0xaf9280), clay = color(0x806253), umber = color(0x443033)
const ember = color(0xff6d20), gold = color(0xffae39)

export const tortoiseLegs: readonly LegSpec[] = [true,false].flatMap(fore => [1,-1].map(side => ({
  fore, hipX:fore ? .407 : -.415, hipY:.44, hipZ:side*.284,
  upper:.18, lower:.176, cannon:.112, ankle:.07,
  footX:fore ? .476 : -.441, footZ:side*.351,
})))

// The shell is one pattern at every distance: five plates along the spine, six down each side and ten round the
// rim, parted by glowing fissures. A level only chooses where to sample it, so a tortoise never changes its
// markings as it walks off. A fissure is as wide as the gap to the next sample, so each one has samples close on
// both sides: they keep the orange filament narrow and roll the basalt lip into it. The far level starts while a
// shell is still 50 pixels long, and fewer samples would smear the fissures into blobs of light, so it keeps the
// middle one's.
const PLATES = { spine: 5, side: 6, rim: 10 }, FISSURES = [.403,1.13,1.51]
// Angles from the spine, in radians.
const arcs = [
  [0,.2,.362,.403,.444,.57,.79,.99,1.09,1.13,1.17,1.33,1.47,1.51,1.55,1.72,2.12,2.6,Math.PI],
  [0,.34,.403,.466,.78,1.08,1.13,1.18,1.46,1.51,1.55,2.12,Math.PI],
]
// Places from nose to tail, in thirtieths of the shell: side joints fall on fives, spine joints on sixes, rim on threes.
const courses = [
  Array.from({length:31}, (_,i) => i),
  [0,2,3,4,5,6,7,9,10,11,12,14,15,16,18,19,20,21,23,24,25,26,27,28,30],
]

function carapace(s: Sculpt, variant: number, d: number) {
  const level = Math.min(d,1), arc = arcs[level], rings = 2*(arc.length-1), course = courses[level], steps = course.length-1
  const rows = Array.from({length:steps+1}, (_,i) => [1.68*i/steps-.84,0,0,.5,.6])
  s.loft(rows, (p,h,f,at) => {
    const k = Math.round(Math.acos(THREE.MathUtils.clamp(h,-1,1))*rings/(2*Math.PI))
    const latitude = arc[k], row = Math.round(at*steps), t = course[row]/30
    const spine = latitude < .405, rim = latitude > 1.13
    // Five vertebral pillows meet six side plates and smaller marginal
    // scutes. Stagger the joints and bow each course a little by hand.
    const plates = spine ? PLATES.spine : rim ? PLATES.rim : PLATES.side
    const place = t*plates, meets = Math.abs(place-Math.round(place)) < 1e-6
    const local = meets ? 0 : place%1
    const eased = .5-.5*Math.cos(Math.PI*local)
    const along = t + (eased-local)/plates
    const round = Math.sin(Math.PI*along)
    const a = latitude + .045*Math.sin(17*along+variant*.66)*Math.sin(2*latitude)
    const u = along+.018*Math.cos(5*a+variant*.17)*round
    const hot = (FISSURES.includes(latitude) || meets) && latitude < 1.54 && row > 0 && row < steps
    const width = spine ? latitude/.403 : rim ? (latitude-1.13)/.38 : (latitude-.403)/.727
    const crown = Math.sin(Math.PI*local)*Math.max(0,Math.sin(width*Math.PI))
    const lift = latitude > 1.54 ? 1 : hot ? .96 : 1+.061*crown
    const radius = (.018 + .982*Math.sin(Math.PI*u))*lift
    p.x = -.84*Math.cos(Math.PI*u)
    p.z = (f < 0 ? -1 : 1)*Math.sin(a)*radius*.612
    p.y = .532 + Math.cos(a)*radius*(a < Math.PI/2 ? .527 : .287)
    if (hot) return mix(ember,gold,.42+.32*Math.cos(a*4+9*u+variant))
    if (latitude > 1.54) return mix(umber,clay,.36+.25*Math.cos(16*u))
    const stone = mix(slate,ash,.48+.24*Math.cos(26*u+3*a+variant))
    return mix(basalt,stone,.41+.51*crown+.07*Math.cos(14*a))
  }, { rings,steps:1,grain:.48 })
}

function leg(ctx: Coat, root: THREE.Group, spec: LegSpec) {
  const upper = joint(root,'Shoulder'), lower = joint(root,'Shin')
  const cannon = joint(root,'Wrist'), foot = joint(root,'Padded foot')
  const segments = [upper,lower,cannon]
  const lengths = [spec.upper,spec.lower,spec.cannon]
  const widths = [.132,.112,.093,.099]
  segments.forEach((pivot,i) => {
    part(ctx,pivot,'Pebbled hide',(s,d) => {
      const length = lengths[i], a = widths[i], b = widths[i+1]
      const rows = [[0,.037,0,a*.86],[0,-length-.032,0,b*.85]]
      if (d < 2) rows.splice(1,0,[0,-length*.5,0,(a+b)*.5])
      if (!d) rows.splice(1,0,[0,-.008,0,a])
      s.loft(rows,(p,h,f,t) => mix(umber,clay,.31+h*.28+.14*Math.cos(16*t+3*f)),
        { rings:[9,6,4][d],steps:1 })
      if (!d && spec.fore && i < 2) {
        for (let j = -1; j <= 1; j++) {
          s.oval([a*(.95-.16*Math.abs(j)),-.064-.026*Math.abs(j),j*a*.49],
            [.021,.044,.034],j ? clay : sand,0,5)
        }
      }
    })
  })
  part(ctx,foot,'Broad sole',(s,d) => {
    const rows = [[-.088,.044,0,.023,.045],[.012,.059,0,.059,.111],[.136,.037,0,.025,.064]]
    if (d < 2) rows.splice(2,0,[.096,.046,0,.046,.095])
    s.loft(rows,(p,h) => mix(umber,clay,h*.61+.25),{rings:[10,6,4][d],steps:1})
    if (!d) for (let j = -1; j <= 1; j++) {
      const x = .14-.022*Math.abs(j)
      s.loft([[x-.046,.039,j*.05,.027,.034],[x,.031,j*.055,.023,.03],[x+.021,.025,j*.055,.013,.014]],
        sand,{rings:6,steps:1})
    }
  })
  return { upper, lower, cannon, foot }
}

export function basaltTortoise(ctx: Coat, root: THREE.Group, variant = 0) {
  const trunk = joint(root,'Basalt trunk',0,.44)
  const torso = joint(trunk,'Shell bed',0,-.44)
  const shell = part(ctx,torso,'Pillow basalt',(s,d) => carapace(s,variant,d))
  const rig: CreatureRig = { root, trunk, legs:tortoiseLegs.map(spec => leg(ctx,root,spec)), fold:[.42,.31] }
  const neck = joint(torso,'Neck',.515,.438)
  part(ctx,neck,'Neck folds',(s,d) => {
    const rows = [[-.04,0,0,.145],[.53,0,0,.094]]
    if (d < 2) rows.splice(1,0,[.13,-.031,0,.123],[.25,-.032,0,.104],[.38,-.017,0,.099])
    s.loft(rows,(p,h,f,t) => mix(umber,sand,.46-.24*h+.095*Math.cos(t*37)),
      {rings:[11,7,4][d],steps:d ? 1 : 2})
  })
  const head = joint(torso,'Brow')
  const nose = joint(head,'Nose',.204,-.037)
  const eyes = joint(head,'Eyes',.067,.026)
  part(ctx,head,'Dappled cheeks',(s,d) => {
    const rows = [[-.11,.01,0,.039],[-.066,.012,0,.092,.097],[.006,.008,0,.118,.119],
      [.082,0,0,.103,.11],[.151,-.016,0,.076,.082],[.193,-.024,0,.047,.048],[.204,-.037,0,.018,.026]]
    s.loft(d === 2 ? [rows[0],rows[2],rows[4],rows[6]] : rows,(p,h,f,t) =>
      mix(clay,sand,.49-h*.37+.1*Math.sin(18*f+17*t)),{rings:[13,8,4][d],steps:d ? 1 : 2})
    if (!d) for (const side of sides) {
      s.oval([.187,.006,side*.028],[.011,.007,.007],umber,.16,5)
      s.tube([[.096,-.042,side*.092,.003],[.158,-.054,side*.072,.004],
        [.193,-.054,side*.042,.004],[.203,-.05,0,.003]],umber,5,1)
    }
  })
  part(ctx,eyes,'Dark honey eyes',(s,d) => {
    for (const side of sides) {
      if (!d) s.oval([0,0,side*.102],[.044,.042,.021],umber,0,8)
      s.oval([.003,0,side*.113],[.035,.035,.023],0x21161a,0,d ? 6 : 10)
      if (!d) {
        s.oval([.011,.004,side*.126],[.023,.023,.013],0x100d13,0,7)
        s.oval([.018,.017,side*.135],[.007,.007,.006],0xfff9ef,0,5)
      }
    }
  },true,1)
  const reach = new THREE.Vector3(), forward = new THREE.Vector3(1,0,0)
  return {
    rig, nose, eyes, shellLength:1.68,
    pose(p: TortoiseLook) {
      shell.userData.volcanicLight = .21 + 1.67*p.bask
      const yaw = p.yaw*(1-p.tuck), pitch = p.pitch*(1-p.tuck)
      const length = .342+.324*p.reach
      head.position.set(lerp(.515+length*Math.cos(.67*yaw),.587,p.tuck),
        lerp(.48-.174*p.reach-.232*pitch,.335,p.tuck),length*Math.sin(.67*yaw))
      head.rotation.set(0,-yaw,-pitch,'YZX')
      reach.subVectors(head.position,neck.position)
      neck.scale.x = reach.length()/.5
      neck.quaternion.setFromUnitVectors(forward,reach.normalize())
      eyes.scale.y = Math.max(.015,1-Math.max(p.blink,p.tuck))
    },
  }
}
