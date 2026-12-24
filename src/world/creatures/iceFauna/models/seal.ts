import { Group, Vector3, Quaternion, MathUtils } from 'three/webgpu'
import { Sculpt, joint, sides, color, mix, smooth, type Paint } from '../../worldFauna/sculpt'
import { section } from './spine'
import { look, signed, unit } from './face'
import { SEAL_THROW, type IceBuilder, type SealPose } from './types'

const slate = color(0x374655), grey = color(0x81909d), silver = color(0xe5e0d4)
const colorLip = color(0x693f4a), velvet = color(0x273541)

// The hitch, in radians at full `hump`: how far the chest tips down to plant, how far it lifts as
// it is thrown forward, and how far the hindquarters are drawn down under the humped back.
const HUMP_PLANT = .3, HUMP_REACH = .08, HUMP_GATHER = .65

const STAND = .348
const neck = color(0x8494a1)

function dapple(offset: number, lift = 0): Paint {
  return p => {
    const x = p.x + offset
    // Sculpt samples paint immediately before writing each vertex. Spread
    // the load across the belly, leaving a slight curve as it meets the flank.
    if (x < .58 && p.y < 0) {
      const weight = smooth(x,-1,-.6)*(1-smooth(x,.32,.58))*smooth(-p.y,.06,.27)
      p.z *= 1 + .11*weight
      const depth = -p.y + .031*weight
      const excess = depth - STAND + .028*p.z*p.z
      p.y += weight*(.5*(excess + Math.sqrt(excess*excess + .000064)) - .031)
    }
    const y = p.y + lift
    // Two slow, unrelated waves, each several rows of the mesh across, with a soft edge. The
    // old pattern turned faster than the mesh could follow, so each pale spot filled one cell
    // of it and came out as a hard diamond.
    const broad = Math.cos(7.3*x + 1.7*Math.sin(5.1*y + 2*p.z)) * Math.sin(8.9*p.z + 3.1*y + 1.3*Math.sin(4.3*x))
    const fine = Math.cos(11.2*x + 4*p.z + 1) * Math.sin(6.7*y - 9.4*p.z)
    const cloud = .62*broad + .38*fine
    const coat = mix(grey,slate,smooth(y,-.03,.27))
    const belly = smooth(-y,.025,.28)
    // Both sides of the turning collar meet in plain grey. The markings
    // fade back in beyond the area that slides under the other part.
    return mix(neck,mix(coat,silver,belly + smooth(cloud,.02,.7)*.5),
      smooth(Math.abs(x-.795),.15,.31))
  }
}

export const buildSeal: IceBuilder<SealPose> = (ctx, scale = 1) => {
  const root = new Group()
  root.scale.setScalar(scale)
  const chest = joint(root,'chest')
  const head = joint(chest,'head',.795,.07)
  const hips = joint(chest,'hips',-.44)
  const jaw = joint(head,'jaw',.17,-.065)
  const eyes = joint(head,'eyes',.226,.042)
  const nose = joint(head,'nose',.415,.006)
  const skin = { rings: 26, steps: 3, grain: .09 }
  const profile = [
    [-1.22,-.025,.026,.066],[-1.137,-.02,.104,.16],[-.998,-.015,.171,.223],
    [-.83,-.01,.24,.28],[-.69,0,.286,.311],[-.56,0,.322,.342],[-.44,0,.35,.368],
    [-.25,0,.395,.404],[0,0,.413,.43],[.26,.02,.384,.407],[.5,.07,.309,.35],
    // A neck: narrower behind the skull than the skull itself, so the head reads from behind.
    [.59,.07,.255,.258],[.64,.07,.228,.228],[.717,.07,.22,.22],
    [.795,.07,.218,.218],[.873,.07,.22,.22],[.95,.07,.228,.228],
    [1.002,.07,.187,.201],[1.073,.061,.129,.169],[1.139,.052,.086,.123],[1.193,.062,.044,.061],
  ]
  // Keep the actual keel at each detail level. The far mesh skips rings,
  // and on a roll the lowest point moves from the belly to the flank.
  const keel: { part: Group, levels: number[][] }[] = []
  function support(part: Group, paint: Paint): Paint {
    const levels: number[][] = []
    keel.push({ part, levels })
    let row = 1
    return (p,top,side,t) => {
      if (t < row) levels.push([])
      row = t
      const shade = paint(p,top,side,t)
      levels[levels.length-1].push(p.x,p.y,p.z)
      return shade
    }
  }
  const up = new Vector3(), axis = new Vector3(), inverse = new Quaternion()
  function project(node: Group): number {
    if (node === chest) {
      axis.copy(up).applyQuaternion(inverse.copy(chest.quaternion).invert())
      return 0
    }
    const y = project(node.parent as Group) + axis.dot(node.position)
    axis.applyQuaternion(inverse.copy(node.quaternion).invert())
    return y
  }
  function lowest() {
    const level = root.parent?.userData.level ?? 0
    let low = Infinity
    for (const {part,levels} of keel) {
      const points = levels[level] ?? levels[0]
      const origin = project(part)
      for (let i=0;i<points.length;i+=3) {
        low = Math.min(low,origin + axis.x*points[i] + axis.y*points[i+1] + axis.z*points[i+2])
      }
    }
    return low
  }

  // The two tucked caps turn about the same centre. Unlike the hip
  // extension, the skull's rear rows must not follow the widening chest.
  const collar = [[.078,.204],[.18,.122]]
  const trunk = new Sculpt(ctx,chest,'Silver dapple')
  trunk.loft([...section(profile,6,14,0).slice(0,-2),
    ...collar.map(([x,r]) => [.795+x,.07,0,r,r])],support(chest,dapple(0)),skin)
  trunk.finish()
  const rump = new Sculpt(ctx,hips,'Hindquarters')
  rump.loft(section(profile,0,6,-.44),support(hips,dapple(-.44)),skin)
  rump.finish()
  const skull = new Sculpt(ctx,head,'Weddell muzzle')
  skull.loft([...collar.map(([x,r]) => [-x,0,0,r,r]).reverse(),
    ...section(profile,14,profile.length-1,.795,.07).slice(2)],support(head,dapple(.795,.07)),skin)
  skull.oval([.392,.004,0],[.025,.038,.063],velvet,0,10)
  const glass = new Sculpt(ctx,eyes,'Seal eyes',true)
  for (const s of sides) {
    glass.oval([0,0,s*.18],[.047,.046,.027],0x14212f,0,12)
    glass.oval([.017,.017,s*.202],[.009,.008,.005],0xc8ecff,0,6)
    skull.oval([.333,-.036,s*.067],[.067,.064,.077],0xcad0c9,0,10)
    for (let i = -1; i <= 1; i++) {
      skull.tube([[.346,-.034+i*.02,s*.126,.0029],[.379,-.043+i*.031,s*.19,.002],
        [.36,-.071+i*.03,s*.264,.0006]],silver,5,2)
    }
  }
  glass.finish()
  skull.finish()
  const chin = new Sculpt(ctx,jaw,'Lower lip')
  chin.loft([[0,-.027,0,.073,.144],[.086,-.044,0,.055,.137],
    [.173,-.041,0,.033,.093],[.211,-.022,0,.017,.05]],
  support(jaw,(_,top) => mix(silver,colorLip,smooth(top,.36,.77))),{...skin,rings:14})
  chin.finish()
  const fins = sides.map(s => {
    const fore = joint(chest,s < 0 ? 'foreL' : 'foreR',.35,-.158,s*.315)
    const hind = joint(hips,s < 0 ? 'hindL' : 'hindR',-.66,-.026,s*.093)
    const front = new Sculpt(ctx,fore,'Short fore flipper')
    front.loft([[.098,.023,-s*.042,.039,.061],[0,0,0,.069,.107],
      [-.127,-.046,s*.087,.048,.115],[-.235,-.088,s*.125,.032,.099],
      [-.344,-.103,s*.13,.016,.073],[-.376,-.094,s*.128,.006,.033]],
    support(fore,(_,top,side,t) => mix(grey,velvet,.35+.25*top + smooth(t,.77,1)*Math.abs(Math.cos(7*side)))),
    {...skin,rings:14})
    front.finish()
    const rear = new Sculpt(ctx,hind,'Paired hind fan')
    rear.loft([[.094,0,-s*.026,.036,.05],[0,0,0,.074,.085],
      [-.112,0,s*.047,.052,.108],[-.231,.004,s*.09,.038,.133],
      [-.355,.014,s*.154,.018,.134],[-.467,.024,s*.203,.005,.051]],
    support(hind,(_,top,side,t) => mix(grey,slate,.48 + .26*top + .26*Math.cos(10*side)*t)),{...skin,rings:16})
    rear.finish()
    return {s,fore,hind}
  })
  return { root, model: {
    length: 2.8, stand: STAND, nose, halfExtents: new Vector3(1.61,.44,.56),
    pose(p) {
      const beat = unit(p.stroke)*Math.sin(p.strokePhase)
      const arch = unit(p.arch), bend = signed(p.bend)
      // One hump, front to back: the chest tips down and plants; the hindquarters are drawn
      // down and under while it holds; then the chest lifts and is thrown forward over them and
      // everything lies flat again. Each part is zero at both ends of the turn.
      const hump = unit(p.hump), u = ((p.humpPhase/(2*Math.PI))%1+1)%1
      const plant = smooth(u,0,.3)*(1-smooth(u,SEAL_THROW[0],.7))
      const reach = smooth(u,.5,.7)*(1-smooth(u,SEAL_THROW[1],1))
      const gather = smooth(u,.15,SEAL_THROW[0])*(1-smooth(u,.75,1))
      const down = hump*(HUMP_PLANT*plant-HUMP_REACH*reach), tuck = hump*HUMP_GATHER*gather
      chest.rotation.z = .18*arch - down
      hips.rotation.set(0,.45*bend+.23*beat,-.67*arch + tuck + down)
      // The head stays about level while the chest tips under it.
      look(head,eyes,p,.59,.32*arch + .85*down)
      // The cast rolls the holder, so ice normal in model space can point sideways or down.
      up.set(0,1,0)
      if (root.parent) up.applyQuaternion(inverse.copy(root.parent.quaternion).invert())
      up.applyQuaternion(inverse.copy(root.quaternion).invert())
      jaw.rotation.z = -.54*unit(p.yawn)
      for (const {s,fore,hind} of fins) {
        const lift = unit(s < 0 ? p.foreL : p.foreR)
        const wave = MathUtils.smoothstep(lift,.3,1)*Math.sin(p.scratch)
        // Fold the lower paddle against the ribs while rolling across it.
        const fold = 1-smooth(s*up.z,-.74,-.08)
        fore.position.z = s*(.315-.075*fold)
        fore.rotation.set(-s*(.53*lift+.15*wave),s*((.97*lift+.17*wave)*(1-fold)-.62*fold),-.6*lift)
        // Drawn under, the hind flippers trail flat on the ice together.
        hind.rotation.set(.26*s*beat,.45*beat+.13*bend,-.27*arch-.8*tuck)
      }
      const offset = -STAND - lowest()
      chest.position.copy(up).multiplyScalar(offset)
    },
  } }
}
