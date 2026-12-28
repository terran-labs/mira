import type { Vector3 } from 'three/webgpu'
import { along, mix, ramp, swimmer, type Pigment, type Point } from './skin'

const { sin, cos, abs, PI, round } = Math
// Centre, depth and beam of the abdomen and carapace. The third segment
// rises above the head and the last two sweep down into the tail fan.
const profile = [
  [-5.91,-1.36,0,0], [-5.53,-1.18,.36,.31], [-4.52,-.73,.51,.43],
  [-3.35,-.15,.68,.54], [-2.34,.45,.86,.62], [-1.47,.94,1,.73],
  [-.73,.89,1.04,.8], [.25,.59,1.07,.89], [1.66,.23,1.13,.96],
  [2.8,.18,1.06,.97], [4.13,.24,.91,.88], [5.04,.4,.61,.55], [5.66,.55,0,0],
]
const edges = [-5.25,-4.2,-3.12,-2.03,-.54,.69,1.73]
const silica: Pigment = [.72,.65,.44,.21]
const feeler: Pigment = [.77,.76,.53,.42]
const claw: Pigment = [.93,.54,.145,.67]

export function glowShrimp(level?: number, eye?: Vector3) {
  const { root, joint, skin, cut, solid, glass, detail: d, loft, blade, oval, finish } = swimmer(level)
  const thorax = joint(root,'Carapace')
  const arch = joint(thorax,'Abdomen',.8,.47)
  const bend = joint(arch,'Third segment',-2.18,.47)
  const tail = joint(bend,'Tail',-2.21,-1.23)
  const fan = joint(tail,'Telson',-1.77,-.84)
  const back: Point = [-1,0,0]
  const shell = skin(thorax,cut(arch,[.68,0,0],back,1.3),cut(bend,[-1.34,0,0],back,.93),
    cut(tail,[-3.6,0,0],back,1.26),cut(fan,[-5.42,0,0],back,.76))

  const stations = level === 2 ? [-5.91] : [-5.91,-5.66]
  for (const x of edges) {
    if (level === 0) stations.push(x-.13,x-.041)
    if (level !== 2 || x < 0 || x > 1) stations.push(x)
    if (level === 0) stations.push(x+.18,x+.39,x+.61)
    if (level === 1 && x<0) stations.push(x+.47)
  }
  if (level === 0) stations.push(2.62,2.89,3.16,3.54,3.96,4.29,4.69,5.03,5.33,5.54)
  else stations.push(2.61,3.69,4.54,5.15)
  stations.push(5.66)
  loft(glass,shell,(u,a,[x]) => {
    const joint = edges.includes(stations[round(u*(stations.length-1))])
    const fleck = .5+.5*cos(29*a+13*x)
    const band = joint ? d(.83,.57,.36)*fleck : .057*fleck
    return [mix(.74,.98,band),mix(.84,.59,band),mix(.79,.24,band),.012+.32*band]
  },stations.length-2,d(14,8,5),(u,a) => {
    const at = stations[round(u*(stations.length-1))]
    const x = at + .19*sin(a)**2 * ramp(at,-5.85,-4.71)*(1-ramp(at,1.8,3.5))
    const [y,h,w] = along(profile,x), lip = edges.includes(at) ? 1.045 : 1
    return [x,y+h*lip*cos(a),w*lip*sin(a)]
  })

  // Only the small organ under the carapace carries light. The narrow
  // intestinal thread visible through the abdomen is ordinary pigment.
  const lamp = joint(thorax,'Light organ',2.465,.185)
  loft(solid,skin(lamp),(u,a) => {
    const warm = sin(u*PI)**2.6
    return [.19+.68*warm,.102+.246*warm,.019+.029*warm,.47,warm]
  },d(12,5,3),d(9,6,5),(u,a) => {
    const r = d(1,1.18,1.18)*sin(PI*u)**.79*(.59+.63*u+.105*cos(a*3)+.12*sin(11*u))
    return [.74+3.45*u,.185+d(.245,.245,.074)*cos(1.52*PI*u)+.515*r*cos(a),.425*r*sin(a)]
  })
  blade(solid,shell,[.237,.20,.073,.54],[
    [-5.45,-1.06,0,0],[-3.45,-.02,0,.035],[-1.28,1.18,0,.059],[.54,.63,0,.079],[2.62,.1,0,0],
  ],d(15,6,3),d(4,3,3))
  blade(glass,shell,feeler,[[4.04,.64,0,0],[5.1,.85,0,.21,.16],[6.67,1.04,0,.089,.06],
    [7.5,1.34,0,0]],d(8,4,2),d(5,3,3))

  // Two pairs of uropods spread to either side of a single pointed telson.
  for (let lobe = -2; lobe <= 2; lobe++) {
    const f = abs(lobe)/2
    blade(glass,shell,(u,a) => {
      const rim = ramp(u,.69,.98)
      return [.38+.46*rim,.71-.17*rim,.51-.28*rim,.27+.27*rim+.11*abs(cos(a))]
    },[[-5.02,-1.02,0,0],[-5.69,-1.33,.174*lobe,.19,.13],
      [-6.86+.33*f,-1.98+.37*f,.595*lobe,.415,.097],
      [-7.53+.51*f,-2.47+.69*f,.74*lobe,0]],d(7,3,1),d(6,4,4),[0,1,0])
  }
  const arms: { side: number; antenna: typeof thorax; wrist: typeof thorax; tips: typeof thorax; paddle: typeof thorax }[] = []
  for (const side of [-1,1]) {
    blade(glass,shell,silica,[[3.81,.5,.34*side,0],[4.5,.68,.8*side,.27],[4.84,.9,1.06*side,0]],
      d(4,2,1),d(6,3,3))
    const eye: Point = [4.83,.93,side*1.055]
    oval(solid,shell,(u,a) => {
      const rim = ramp(abs(u-.5),.29,.41)
      return [.006+.16*rim,.015+.115*rim,.017+.029*rim,.103]
    },eye,[.344,.35,.351],d(11,4,2),d(16,6,5))
    if (level !== 2) oval(solid,shell,[.92,1,.94,.14],[5.026,1.14,side*1.26],[.056,.058,.047],d(5,2,2),d(9,4,3))
    const antenna = joint(thorax,'Antenna',4.87,.46,.45*side)
    const reach = skin(shell,cut(antenna,[5,.53,side*.53],[1,0,.28*side],.76))
    blade(glass,reach,feeler,[[4.31,.34,.26*side,0],[5.61,.46,.9*side,.054],
      [8.23,.71,2.04*side,.039],[10.77,1.34,3.91*side,.026],[12.59,2.59,5.36*side,0]],d(12,5,3),d(4,3,3))
    blade(glass,reach,silica,[[4.57,.37,0,0],[6.04,.09,.55*side,.068],
      [7.8,.12,.98*side,.047],[9.5,.81,1.56*side,0]],d(7,4,2),d(4,3,3))

    if (level !== 2) {
      blade(glass,shell,silica,[[4.11,.13,.48*side,0],[4.98,-.16,.49*side,.121,.081],
        [5.66,-.26,.47*side,.088],[6.17,-.89,.73*side,0]],d(8,4,2),d(5,3,3))
      // Small bronze points at the overlapping abdominal plates.
      if (level === 0) for (const x of edges) {
        const [y,h,w] = along(profile,x+.14)
        oval(solid,shell,[.255,.156,.042,.47],[x+.14,y-.31*h,side*w*.96],[.054,.062,.037],2,4)
      }
    }
    // Ochre reflected from the belly falls across the bases of the feet.
    const wrist = joint(thorax,'Picking legs',3.7,-.48,side*.4)
    const tips = joint(wrist,'Pincers',.78,-1.13,side*.66)
    const fingers = skin(shell,cut(wrist,[3.75,-.55,.5*side],[.11,-1,.45*side],.56),
      cut(tips,[4.48,-1.62,1.06*side],[.58,-1,0],.48))
    for (let i=0; i<5; i++) {
      const x = 4.18-.58*i, z = side*(1.2+.16*i)
      const end = x+2.25-.91*i, low = -2.71+.15*cos(i*2)
      const hold = i < 2 ? fingers : shell
      const wristX = mix(x,end,.79)
      blade(glass,hold,(u) => [.84,.53+.17*u,.22+.29*u,.26-.08*u],[[x,-.14,side*.32,0],[x+.05,-.81,.77*side,.099],
        [x+.29-.23*i,-1.38,1.13*side,.079],[wristX,low+.69,z,.067],[end,low,z,0]],
        d(i < 2 ? 11 : 8,4,2),d(i < 2 ? 5 : 4,3,3))
      if (i < 2) for (const fork of [-1,1]) {
        // Both jaws start at the same wrist centre, in the last leg section.
        blade(glass,hold,claw,[[mix(wristX,end,.65),low+.235,z,0],[mix(wristX,end,.78),low+.152,z,.05],
          [end+.018,low-.043,z,.088],[end+.185+.123*fork,low-.22+.074*fork,z,.045],
          [end+.29+.039*fork,low-.411,z,0]],d(7,3,2),d(4,3,3))
      }
    }
    const paddle = joint(arch,'Swimmerets',-1.84,-.43,side*.32)
    const feet = skin(shell,cut(paddle,[-1.3,-.25,.38*side],[0,-1,.18*side],.62))
    for (let i=0; i<5; i++) {
      const x = 1.27-i*.87, [y,r] = along(profile,x), b = y-r
      blade(glass,feet,silica,[[x,y-.34,.31*side,0],[x-.23,b-.051,.49*side,.079,.067],
        [x-.62,b-.59,.68*side,.19,.065],[x-1.25,b-1.069,.86*side,0]],d(5,2,1),d(4,4,3))
    }
    arms.push({side,antenna,wrist,tips,paddle})
  }
  return finish((phase,turn,act) => {
    // Even a shrimp beside the lens may use the cheapest skin when its
    // neighbours have the close slots. Enlarge only by actual distance.
    if (eye) {
      const far = ramp(root.position.distanceTo(eye),5,7)
      const girth = mix(1,3.9/1.18,far)
      lamp.scale.set(mix(1,4.72/3.45,far),girth,girth)
    }
    thorax.rotation.z = -.136*act
    arch.rotation.y = .21*turn+.041*sin(phase)
    bend.rotation.y = .33*turn+.058*sin(phase-.9)
    bend.rotation.z = .076*sin(phase-.73)+.108*act
    tail.rotation.z = .139*cos(phase-.95)-.23*act
    fan.rotation.z = .12*cos(phase-1.61)-.15*act
    fan.rotation.x = .16*turn+.18*sin(phase-.77)
    for (const {side,antenna,wrist,tips,paddle} of arms) {
      const pick = side*cos(phase-.94)*act
      antenna.rotation.y = side*.105*sin(phase+.55*side)-turn*.22
      antenna.rotation.z = .087*sin(phase+.75*side)+.109*act
      wrist.rotation.z = .14+.215*pick-.27*act
      tips.rotation.z = -.15+.287*pick-.21*act
      paddle.rotation.z = .113*sin(phase+.25*side)
    }
  })
}
