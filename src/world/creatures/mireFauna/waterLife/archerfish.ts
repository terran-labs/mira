import { along, mix, ramp, swimmer, type Pigment, type Point } from './skin'

const { sin, cos, sqrt, abs, max, PI } = Math
// Tail to lip, with upper and lower outlines independent of the lateral line.
const profile = [
  [-10.98,1.09,1.09,0], [-10.6,2.45,-.42,.72], [-9.1,2.8,-.84,.99],
  [-7.4,3.57,-2.21,1.45], [-4,4.29,-4.31,2.02], [-.4,4.46,-5.45,2.45],
  [3.4,4.05,-5.68,2.61], [6.4,3.62,-5.01,2.45], [8.8,3.17,-4.02,2.1],
  [11.3,2.34,-2.53,1.63], [13.5,1.36,-1.11,1.01], [14.7,.79,.01,.59], [15,.52,.52,0],
]

function flank(x: number, y: number) {
  const [top, bottom, w] = along(profile, x)
  const q = (2*y - top - bottom) / max(.01, top - bottom)
  return w * sqrt(max(0, 1-q*q))
}

// Each saddle has its own length and leans towards the tail. Rings follow
// the edges all the way round the back, even on the small silhouette.
const markings = [
  [-9.54,.64,-.79,.26], [-5.9,1.38,-.062,.51], [-.92,1.27,-.23,.69],
  [3.68,.98,-.37,.46], [7.88,.68,-.23,.33],
]

export function archerfish(level?: number) {
  const { root, joint, skin, cut, solid, detail: d, loft, blade, oval, finish } = swimmer(level)
  const trunk = joint(root,'Shoulder')
  const head = joint(trunk,'Head',6)
  const loin = joint(trunk,'Loin',-1)
  const stock = joint(loin,'Peduncle',-5,.55)
  const fan = joint(stock,'Fan',-4.3,.52)
  const back: Point = [-1,0,0]
  const hide = skin(head, cut(trunk,[6,0,0],back,2), cut(loin,[-1,0,0],back,3.3),
    cut(stock,[-6,0,0],back,2.8), cut(fan,[-10.3,0,0],back,1.7))
  const rows: number[][] = [[-10.98,0]]
  for (const [centre,w,tip,taper] of markings) {
    const edge = .5+.32*taper
    rows.push([centre-w-edge,0,tip,taper],[centre-w,1,tip,taper])
    if (level === 0) rows.push([centre,1,tip,0])
    rows.push([centre+w,1,tip,-taper],[centre+w+edge,0,tip,-taper])
  }
  rows.push([9.85,0],[11.3,0],[12.7,0],[13.7,0],[14.5,0],[14.89,0],[15,0])
  const rowAt = (u: number) => rows[Math.round(u*(rows.length-1))]
  loft(solid,hide,(u,a,[x,y]) => {
    const up = cos(a), [,ink,tip] = rowAt(u)
    const dark = ink ? ramp(up,tip-.084,tip+.096) : 0
    const back = ramp(up,.3,.99), belly = ramp(-up,.25,.97)
    const brass = .5 + .5*sin(x*1.05 - y*.53)
    const glint = .038*brass + .046*cos(2.2*x+4*y)
    const r = .368+glint+.214*belly-.265*back
    const g = .426+glint+.156*belly-.316*back
    const b = .476+glint+.088*belly-.386*back-.073*brass
    return [mix(r,.006,dark),mix(g,.011,dark),mix(b,.017,dark),.26+.18*back,.285*(1-dark)]
  }, rows.length-2,d(22,12,8),(u,a) => {
    const [at,,tip=0,edge=0] = rowAt(u)
    const up = cos(a), k = 1 - ramp(up,tip-.09,tip+.48)
    const bow = (.22*sin(at*.67)+.15)*(1-up*up)*ramp(at,-10.88,-8.61)
    const x = at + k*edge + (tip ? bow : 0)
    const [top,bottom,w] = along(profile,x)
    return [x,mix(bottom,top,.5+.5*up),w*sin(a)]
  })

  const fin = (u: number, a: number): Pigment => {
    const margin = ramp(abs(cos(a)),.76,1), ray = .04*cos(12*PI*u)
    return [mix(.19+ray,.021,margin),mix(.244+ray,.032,margin),mix(.16+ray,.033,margin),.38]
  }
  // The rays spread from the peduncle. Carry each one out to the trailing
  // edge, so even the reduced fan has a clean rim across the light.
  loft(solid,hide,(u,a) => {
    const shaft = .5+.5*cos(u*d(28,14,8)*PI)
    const base = .145+.129*shaft+.052*sin(a)**2
    return [base*.82,base,base*.71,.36]
  },d(27,13,7),d(8,6,5),(u,a) => {
    const f = 2*u-1, taper = sin(u*PI)**.28
    const aft = -14.92 + .105*cos(2*PI*f) + .75*f*f
    const fore = -9.47-4.55*abs(f)**3.3
    const x = mix(aft,fore,.5+.5*cos(a)*taper)
    const spread = ramp(-x,9.3,14.55)
    return [x,1.07 + f*(1.29+2.66*spread)*(1-.057*abs(f)**10),-(.066+.175*(1-spread))*taper*sin(a)]
  })
  for (const s of [-1,1]) {
    const finLine = s > 0
      ? [[-10.09,2.31,2.31],[-9.38,2.36,3.54],[-6.68,2.49,5.03],[-4.43,3.65,5.31],[-.92,3.98,4.74],[1.4,3.97,3.97]]
      : [[-10.22,-.26,-.26],[-9.63,-1.46,-.11],[-7.31,-3.53,-1.32],[-4.94,-4.97,-2.89],[-2.04,-5.48,-4.35],[-.61,-4.98,-4.98]]
    loft(solid,hide,(u,a) => {
      const rim = ramp(s*cos(a),.39,.89), ray = .041*sin(22*PI*u)
      return [mix(.247+ray,.013,rim),mix(.267+ray,.021,rim),mix(.134+ray,.028,rim),.36]
    },d(20,8,5),d(8,5,4),(u,a) => {
      const v = .5+.5*cos(a)
      const x = mix(finLine[0][0],finLine[5][0],u) - .78*(v-.5)*s*sin(PI*u)
      const [lo,hi] = along(finLine,x)
      return [x,mix(lo,hi,v),.112*sin(PI*u)**.5*sin(a)]
    })
  }

  const jaw: Pigment = [.247,.29,.253,.35]
  const oars: { side: number; finBone: typeof head }[] = []
  for (const side of [-1,1]) {
    const finBone = joint(trunk,'Pectoral',5.79,-1.43,side*1.95)
    oars.push({ side, finBone })
    const finSkin = skin(hide,cut(finBone,[5.8,-1.45,side*2.16],[-.3,0,side],.7))
    blade(solid,finSkin,fin,[[6.11,-1.28,side*1.48,0],[5.56,-1.66,side*2.6,.52,.17],
      [4.21,-1.98,side*3.8,.74,.092],[2.4,-2.46,side*4.64,.67,.062],[1.53,-2.8,side*4.9,0]],
      d(11,6,3),d(8,6,4))
    blade(solid,hide,fin,[[3.81,-4.71,side*.66,0],[3.06,-5.42,side*.95,.33,.14],
      [1.14,-5.79,side*1.34,.45,.1],[-.03,-5.58,side*1.51,0]],d(7,4,2),d(6,4,3))

    if (level !== 2) {
      // Nest the gill cover in the cheek. Its shadow narrows towards both ends.
      loft(solid,hide,(u,a) => {
        const edge = ramp(cos(a),-.93,-.37)
        return [.088+.326*edge,.131+.343*edge,.137+.322*edge,.32]
      },d(16,7,4),d(8,5,4),(u,a) => {
        const curve = sin(PI*u)
        const x = 7.13-.93*curve+.32*u+.305*curve*cos(a), y = 1.81-5.56*u
        return [x,y,side*(flank(x,y)+.113*curve-.042)+.079*curve*sin(a)]
      })
      oval(solid,hide,[.063,.06,.041,.47],[13.24,.968,side*flank(13.24,.968)],[.106,.069,.075],3,6)
    }
    // The eye follows the taper of the cheek. Iris, limbus and pupil occupy
    // distinct rings in the same closed lens.
    const iris = level === 0 ? [0,.68,.94,1,.94,.85,.78,.72,.6,.54,.48,.22,0]
      : [0,.92,1,.84,.68,.51,.43,0]
    const radius = (u: number) => iris[Math.round(u*(iris.length-1))]
    loft(solid,hide,(u,a) => {
      const r = radius(u), irisLight = u > .34 && r >= .51 && r < .85 ? .565-.41*sin(a)+.063*cos(13*a) : 0
      return [.004+.89*irisLight,.009+.62*irisLight,.012+.21*irisLight,.14]
    },iris.length-2,d(32,16,12),(u,a) => {
      const r = radius(u), x = 10.86+.137*(1-r*r)+side*1.41*r*cos(a), y = .592+.083*(1-r*r)+1.41*r*sin(a)
      const rise = u < .25 ? -.5*(1-u*4) : .087+.297*(1-r*r)
      return [x,y,side*(flank(x,y)+rise)]
    })
    if (level !== 2) {
      oval(solid,hide,[.88,.99,1,.12],[11.13,1.02,side*(flank(11.13,1.02)+.348)],[.14,.127,.091],d(6,2,2),d(10,5,4))
    }
  }
  // Each lip wraps continuously around the snout. The lower jaw projects
  // beyond the upper, with a narrow channel where the water emerges.
  const lip: Point[] = []
  for (let i = -10; i <= 10; i++) {
    const f = i/10, x = 15-3.65*f*f, y = .52-1.81*f*f*ramp(abs(f),0,.52)
    const width = max(.79*sin(abs(f)*3.21),flank(x,y))
    lip.push([x+.069*(1-f*f),y,Math.sign(f)*width])
  }
  blade(solid,hide,(u) => {
    const corner = .22*ramp(abs(.5-u),.17,.4)
    return [.018+corner,.024+corner,.017+corner,.49]
  },lip.map(([x,y,z]) => [x,y,z*1.01,.043*(1-.69*ramp(-y,-.39,.97))]),d(27,13,9),d(6,4,3),[0,1,0])
  blade(solid,hide,jaw,lip.map(([x,y,z]) => [x+.018,y-.101,z,.092*(1-.79*ramp(-y,-.43,.45))]),d(27,13,9),d(7,5,4),[0,1,0])
  return finish((phase,turn,act) => {
    trunk.rotation.z = act*.44
    head.rotation.z = act*.085
    head.rotation.y = -.14*turn-.03*sin(phase)
    loin.rotation.y = .11*sin(phase-.65)+turn*.27
    stock.rotation.y = .21*sin(phase-1.32)+turn*.35
    fan.rotation.y = .255*sin(phase-2.28)+turn*.28
    for (const { side, finBone } of oars) {
      finBone.rotation.x = side*(.22*sin(phase)+act*.37)
      finBone.rotation.y = side*(.23*cos(phase)+act*.13)
    }
  })
}
