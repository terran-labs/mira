import { archHeight, club, tidalStone } from '../caves/tidalClub'
import { pillars } from './tidalSeats'
import { bracket, v, voice, type Tissue, type Surface } from './tidalShapes'

const {sin,cos,PI}=Math
const light=[0x26faff,0xff328c,0x9864ff,0xffba37]
const shale=[0x394466,0x505572,0x364966,0x493f62,0x355668]

/** Two intergrown crystals. Angular seams, bright fracture planes and
 * a second, paler colour along the broken edge. */
function prism(out:Tissue,p:ReturnType<typeof v>,r:number,h:number,col:number,lean:number) {
  out.rings(6,5,(j,a)=>{
    const f=[0,.13,.68,.83,1][j], w=r*[.28,.94,1,.68,.006][j]
    const hot=sin(a*2+lean)>.3
    out.vertex(v(p.x+lean*f+w*cos(a),p.y+h*f,p.z+Math.sign(h)*w*sin(a)),
      j===4 ? 0xfaffff : col,(hot?1:.47)*[.13,.34,.76,1.53,2.6][j],voice.bass)
  })
}

function* flutes(out:Tissue,sea:number) {
  for (const [i,[x,z]] of pillars.entries()) {
    const h=i<2?archHeight(x)+.1:Math.hypot(x,z)<7?8.55:5.4, col=light[i%4]
    const a=Math.atan2(-z,-x)
    out.rings(out.sample(28,16),12,(j,t)=>{
      const u=j/11
      const r=.595+.192*(2*u-1)**6+.048*cos(8*t+u)+.025*sin(14*t-u*3)
      out.vertex(v(x+r*cos(t),sea+.88+(h-.2)*u,z+r*sin(t)),shale[(i+j)%5],.16,voice.moss)
    })
    for(let k=0;k<7;k++) {
      const path=[]
      for(let j=0;j<=10;j++) {
        const t=a+k*.897+.093*sin(1.34*j+i+k)+.013*j
        const r=.616+.19*((j-5)*.2)**6
        path.push(v(x+r*cos(t),sea+1+(h-.32)*j/10,z+r*sin(t)))
      }
      out.stem(path,k%2?.032:.059,col,light[(i+1)%4],1.76,voice.snap,0,1,.47)
      if(k%2===1) prism(out,path[3+k%4],.16,.89,col,.21*cos(k))
    }
    for (const side of [-1,1]) {
      const p=v(x+.48*cos(a+side),sea+2.9+.29*side,z+.48*sin(a+side))
      bracket(out,p,.61,.37,.59,voice.hat,true)
      for (let k=0;k<3;k++) prism(out,v(p.x+.2*cos(k*2),p.y-.13,p.z+.2*sin(k*2)),.083,-.36-.18*k,col,.08)
    }
    yield
  }
}

/** A bright narrow axis inside a long penumbra. Each pair of axes
 * crosses at a different height. Vary width independently of the clock. */
function* shafts(out:Tissue,glass:Tissue,roof:readonly Surface[],sea:number) {
  const n=glass.sample(14,9)
  for(let i=0;i<n && roof.length;i++) {
    const p=roof[Math.floor(i*roof.length/n)].point
    const col=light[i%4], a=(i+.17)*2.4
    const top=p.clone()
    top.y-=.81
    prism(out,p,.26,-.86,col,.05)
    prism(out,p,.14,-.66,col,.32)
    const r=i%3===1 ? 10.2 : 4.37
    const target=v(-Math.sign(p.x)*r*(.74+.23*sin(a)),sea+(r>6?.17:1.28),r*cos(a)*.6)
    const width=.014+.006*(i%3)
    for(const [w,intensity,alpha,flare] of [[width,3.3,.86,1.33],[.077,1.66,.29,2.32],[.195,1.24,.129,4.2]]) {
      const foot=target.clone()
      foot.y=Math.max(foot.y,sea+w*flare+.1)
      const axis=foot.clone().sub(top).normalize()
      const across=v(0,1,0).cross(axis).normalize(), along=across.clone().cross(axis)
      glass.rings(8,2,(j,t)=>{
        const r=j?w*flare:w
        const p=(j?foot:top).clone().addScaledVector(across,r*cos(t)).addScaledVector(along,r*sin(t))
        glass.vertex(p,col,intensity,voice.beam,j*.34,alpha)
      })
    }
    // Broken reflections stay just above the sea. Standard fog and the
    // shared above-water pass attenuate them with the other membranes.
    for(let k=0;k<4;k++) {
      const t=a+.039*k
      const path=[]
      for(let j=-4;j<=4;j++) {
        const s=t+j*.014,d=8.57+.38*k+.086*cos(j*.74+i)
        path.push(v(d*sin(s),sea+.073+.014*sin(j),d*cos(s)))
      }
      glass.stem(path,.026,col,col,.97,voice.water,.022,.48,.16)
    }
    yield
  }
}

/** Curved veils with feathered upper and lower edges. Their thickness
 * varies continuously in the shader so crossings dissolve into wisps. */
function* vapour(glass:Tissue,sea:number) {
  for(let k=0;k<14;k++) {
    const inner=k%3===0, r=inner?5.1:7.38+3.74*(k%2)
    const base=sea+(inner?1.06:.11), n=glass.sample(22,13)
    glass.rings(n,5,(j,a)=>{
      const t=k*2.4+.88*cos(a)+.073*j
      const width=sin(a)*(.54+.24*sin(j)), d=r+width+.44*cos(6*t)
      const rise=(.94+.21*sin(t*4)+.24*cos(k+6*t))*j*.25
      const mist=sin(j*PI*.25)*Math.abs(sin(a))
      glass.vertex(v(d*sin(t),base+rise,d*cos(t)),light[k%4],.86,voice.mist,.33,mist*(inner?.28:.47))
    })
    yield
  }
}

export function* canopy(out:Tissue,glass:Tissue,roof:readonly Surface[],sea:number) {
  const point=([x,y,z]:number[])=>v(x,y+sea,z)
  tidalStone((a,b,c,d,i,layer)=>{
    const wet=layer===4
    const col=wet ? light[(i>>2)%4] : shale[(7*i+layer)%5]
    out.quad(point(a),point(b),point(c),point(d),col,
      wet?1.47:layer===2?.55:.17,wet?voice.bass:voice.stone)
  })
  yield
  for (let i=0;i<=32;i++) {
    const x=(i-16)*.66,y=sea+archHeight(x),z=club.archZ
    const col=light[(i>>2)%4]
    out.stem([v(x,y,z+.48),v(x,y+.36,z+.53),v(x,y+.72,z+.48)],.054,0x453060,col,1.23,voice.bass,0,1,.6)
    prism(out,v(x,y+.49,z),.18,.57+.45*cos(i*1.36)**2,col,.105*sin(i))
    if(i%8===0) yield
  }
  // Frame the two turntables, leaving the crossing and the slide clear.
  for(const s of [-1,1]) for(let k=0;k<5;k++) {
    const p=v(s*(.22+k*.51),sea+.79,-6.16+.094*k)
    prism(out,p,.28,2.77+1.63*cos(.81*k)**2,light[(k+(s>0?2:0))%4],s*.3)
  }
  // Catch the overhead light in a cluster on the actual vault. The
  // broad shaft stops at the altar, behind the performers' hands.
  const lens=roof.find(({point})=>Math.abs(point.x)<.05 && Math.abs(point.z+5.84)<.05)
  if (lens) {
    const p=lens.point
    for (let k=0;k<9;k++) {
      const a=2*PI*k/9
      prism(out,v(p.x+.51*cos(a),p.y+.16,p.z+.44*sin(a)),.29,-.98-.35*sin(k*3.42),0x65faff,-.27*cos(a))
    }
    glass.stem([p,v(0,sea+3.22,-5.86)],.44,0xa3fff8,0x73f9ff,1.31,voice.beam,0,.24,2.12)
  }
  yield* flutes(out,sea)
  yield* shafts(out,glass,roof,sea)
  yield* vapour(glass,sea)
}
