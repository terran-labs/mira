/**
 * Materialization hold and release (src/vehicles/effects/Materialize.ts), on every vehicle kind,
 * in a headless physics world stepped the way Game.frame steps it.
 */
import {beforeAll,describe,expect,it,vi} from 'vitest'
import {DETAIL_HYSTERESIS,detailDistances} from '../../src/vehicles/skins/mergeStatic'
import * as T from 'three/webgpu'
import {FIXED_DT,RAPIER,initPhysics} from '../../src/core/physics'
import {VEHICLE_KINDS,createVehicle} from '../../src/vehicles'
import type {Vehicle} from '../../src/vehicles/Vehicle'
import {Materialize,type MaterializeCue,headingOf,restHeight} from '../../src/vehicles/effects/Materialize'
import {harness} from './harness'
import {arrivalLeadDue,materializeArrivalLead,materializeXray,scanProgress} from '../../src/vehicles/effects/materializeParams'
beforeAll(initPhysics)

const KINDS=VEHICLE_KINDS.map(k=>k.kind)
const HOLD=1,HOVER=1.5,HOLD_STEPS=Math.round(HOLD/FIXED_DT)

/** A world with one vehicle and a Materialize system, stepped in either system order. */
function bed(kind:(typeof KINDS)[number],materializeFirst=false){
  const h=harness(),v=createVehicle(h.game,h.terrain,kind,new T.Vector3(3,3,-2),.7);v.isLocal=false
  const cues:{cue:MaterializeCue;y:number;seconds:number}[]=[]
  const m=new Materialize(h.game,h.terrain,{onCue:(cue,p,seconds)=>cues.push({cue,y:p.y,seconds})})
  const systems=materializeFirst?[m,v]:[v,m]
  const step=(n=1,each?:(i:number)=>void)=>{for(let i=0;i<n;i++){for(const s of systems)s.fixedUpdate?.(FIXED_DT);h.world.step();for(const s of systems)s.postPhysics?.(FIXED_DT);each?.(i)}}
  return {h,v,m,cues,step}
}

/** Body properties a hold may touch, to compare before and after. */
function snapshot(v:Vehicle){
  const b=v.body
  return {type:b.bodyType(),mass:b.mass(),gravityScale:b.gravityScale(),linearDamping:b.linearDamping(),angularDamping:b.angularDamping(),ccd:b.isCcdEnabled(),enabled:b.isEnabled(),
    colliders:Array.from({length:b.numColliders()},(_,i)=>{const c=b.collider(i);return {groups:c.collisionGroups(),sensor:c.isSensor(),friction:c.friction()}})}
}

describe('planet entry',()=>{
  it.each(['release','cancel','dispose'])('restores control and visibility on %s',async end=>{
    const {h,v,m,cues,step}=bed('buggy')
    v.isLocal=true
    const done=m.begin(v,{stagedArrival:true,holdSeconds:HOLD})
    const pad={...v.body.translation()}
    h.game.input.state.y=1
    step(2*HOLD_STEPS)
    expect(m.isHeld(v)).toBe(true)
    expect(v.object.visible).toBe(false)
    expect({...v.body.translation()}).toEqual(pad)
    expect(cues).toEqual([])
    if(end==='release'){
      m.revealArrival(v)
      expect(cues.map(c=>c.cue)).toEqual(['materializeStart'])
      step(HOLD_STEPS)
    }else if(end==='cancel')m.cancel(v)
    else m.dispose()
    await done
    expect(v.object.visible).toBe(true)
    expect(m.isMaterializing(v)).toBe(false)
    expect(v.body.isDynamic()).toBe(true)
    if(end!=='dispose')m.dispose()
    v.dispose();h.world.free()
  })
})

it('prepares the live arrival volume for both post targets before a pinned phone sheds effects', async () => {
  const { Game } = await import('../../src/core/Game')
  const { QualityGovernor, graphicsLevel, legacyTier } = await import('../../src/core/quality')
  const { graphicsOverride } = await import('../../src/core/renderOptions')
  const level = graphicsOverride('?gfx=2')!
  const previousTier = graphicsLevel.value
  graphicsLevel.value = legacyTier(level)
  const { h, v, m } = bed('buggy')
  const governor = new QualityGovernor({ level, levelPinned: true, auto: true, devicePixelRatio: 2 })
  governor.setPostActive(true)
  const volumes = new Set<T.Object3D>(m['looks'].map(look => look.volume))
  const covered = new Set<string>()
  const liveSamples = () => governor.settings.post > 0 ? 1 : 4
  let samples = liveSamples()
  // In the phone capture TAAU drew one sample. Shedding post restored the four-sample
  // scene target. A different octave material on the same mesh needs a separate pipeline.
  function visibleVolumes(): string[] {
    const keys: string[] = []
    h.game.scene.traverseVisible(object => {
      if (object instanceof T.Mesh && volumes.has(object)) {
        keys.push([object.uuid, object.material.uuid, object.geometry.uuid, samples].join('/'))
      }
    })
    return keys
  }
  const postChain = {
    render() { for (const key of visibleVolumes()) covered.add(key) },
    coveredVariantKey: (preset: { shed: boolean }) => preset.shed ? 'base' : 'temporal',
    async warmCovered(warm: { draw(): void }, preset: { shed: boolean }) {
      const previous = samples
      try { samples = preset.shed ? 4 : 1; warm.draw() } finally { samples = previous }
    },
  }
  // The parked fleet invokes Materialize.drawReliefEffects on the shed target.
  // Its alternate volume material on the same mesh cannot warm the live material.
  const fleet = { drawReliefFleet: (_all: boolean, draw: () => void) => draw() }
  const game = Object.assign(Object.create(Game.prototype), {
    scene: h.game.scene, camera: new T.PerspectiveCamera(), systems: [m, fleet], canvas: { style: {} }, holdDraws: true, postChain,
    quality: { governor, renderPreset: (level: number, _auto: boolean, shed = false) => ({ level, shed }) },
    renderer: { render() {}, backend: { device: { queue: { onSubmittedWorkDone: async () => {} } } } },
  })
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (frame: () => void) => setTimeout(frame, 1))
  try {
    const preparing = game.precompile()
    await vi.advanceTimersByTimeAsync(500)
    await preparing
    expect(game.incompleteEntryLevel).toBeUndefined()
    game.holdDraws = false
    void m.begin(v, { hold: false })
    const assertPrepared = () => {
      const live = visibleVolumes()
      expect(live).toHaveLength(1)
      for (const key of live) expect(covered.has(key)).toBe(true)
    }
    assertPrepared()
    for (let i = 0; i < 3000 && governor.settings.post > 0; i++) governor.sample(50)
    expect(governor.level).toBe(level)
    expect(governor.settings.post).toBe(0)
    samples = liveSamples()
    assertPrepared()
    for (let i = 0; i < 12000 && !governor.settings.post; i++) governor.sample(12)
    expect(governor.settings.post).toBe(1)
    samples = liveSamples()
    assertPrepared()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    graphicsLevel.value = previousTier
    m.dispose(); v.dispose(); h.world.free()
  }
})

describe.each(KINDS)('%s materializes',kind=>{
  it('ignores local axes, fire, rescue and toggle changes during the hold',()=>{
    const {h,v,m,step}=bed(kind)
    v.isLocal=true
    const before={zorb:v.input.zorb,special:v.input.special}
    Object.assign(h.game.input.state,{x:1,y:1,z:1,w:1,fire:true,zorb:!before.zorb,special:!before.special})
    m.begin(v,{holdSeconds:HOLD})
    step(10)
    expect([v.input.x,v.input.y,v.input.z,v.input.w,v.input.fire]).toEqual([0,0,0,0,false])
    expect({zorb:v.input.zorb,special:v.input.special}).toEqual(before)
    m.cancel(v);m.dispose();v.dispose();h.world.free()
  })

  it('is held level at hover height and at rest, then released on the step the hold ends and drops',async()=>{
    const {h,v,m,cues,step}=bed(kind)
    step(30)
    const before=snapshot(v),heading=headingOf(v.body.rotation()),start=v.body.translation()
    let released=false
    const done=m.begin(v,{holdSeconds:HOLD,hover:HOVER}).then(()=>{released=true})
    const y=restHeight(v)+HOVER
    expect(m.isHeld(v)).toBe(true)
    expect(v.object.userData.materializing).toBe(true)
    let heldSteps=0
    // Push it about and steer it while held: nothing may move it.
    v.input.y=1;v.input.x=1
    step(HOLD_STEPS+5,i=>{
      if(!m.isHeld(v))return
      heldSteps=i+1
      const t=v.body.translation(),r=v.body.rotation(),lv=v.body.linvel(),av=v.body.angvel()
      expect(t.x).toBeCloseTo(start.x,5);expect(t.z).toBeCloseTo(start.z,5);expect(t.y).toBeCloseTo(y,5)
      expect(Math.hypot(lv.x,lv.y,lv.z)).toBeLessThan(1e-4);expect(Math.hypot(av.x,av.y,av.z)).toBeLessThan(1e-4)
      // Level: the up axis is straight up. Heading kept.
      expect(1-2*(r.x*r.x+r.z*r.z)).toBeCloseTo(1,5)
      expect(headingOf(r)).toBeCloseTo(heading,4)
    })
    // Released within one step of the hold time.
    expect(Math.abs(heldSteps-(HOLD_STEPS-1))).toBeLessThanOrEqual(1)
    await done
    expect(released).toBe(true)
    expect(cues.map(c=>c.cue)).toEqual(['materializeStart','materializeRelease'])
    expect(cues[0].seconds).toBe(HOLD)
    expect(snapshot(v)).toEqual(before)
    expect(v.object.userData.materializing).toBeUndefined()
    v.input.y=0;v.input.x=0
    // Under ordinary physics again: it comes down from the hold.
    const top=v.body.translation().y
    step(120)
    // The jet releases automatic altitude hold too, so every kind drops after the cloud.
    expect(v.body.translation().y,'dropped').toBeLessThan(top-.3)
    v.dispose();h.world.free()
  })

  it('holds the same whichever order the systems were added in',()=>{
    const {h,v,m,step}=bed(kind,true)
    step(10)
    m.begin(v,{holdSeconds:HOLD,hover:HOVER})
    const y=restHeight(v)+HOVER
    step(HOLD_STEPS-2,()=>expect(v.body.translation().y).toBeCloseTo(y,5))
    expect(m.isHeld(v)).toBe(true)
    step(3)
    expect(m.isHeld(v)).toBe(false)
    expect(v.body.bodyType()).toBe(RAPIER.RigidBodyType.Dynamic)
    v.dispose();h.world.free()
  })
})

describe('materialize lifecycle',()=>{
  it('a second begin during a hold starts the hold over and keeps the original body type',async()=>{
    const {h,v,m,cues,step}=bed('buggy')
    step(10)
    let first=false,second=false
    m.begin(v,{holdSeconds:HOLD}).then(()=>{first=true})
    step(40)
    m.begin(v,{holdSeconds:HOLD}).then(()=>{second=true})
    step(40)
    expect(m.isHeld(v)).toBe(true)
    step(HOLD_STEPS)
    expect(m.isHeld(v)).toBe(false)
    await Promise.resolve()
    expect(first&&second).toBe(true)
    expect(v.body.bodyType()).toBe(RAPIER.RigidBodyType.Dynamic)
    expect(cues.map(c=>c.cue)).toEqual(['materializeStart','materializeCancel','materializeStart','materializeRelease'])
    v.dispose();h.world.free()
  })

  it('disposing mid hold releases the vehicle and restores its body',async()=>{
    const {h,v,m,cues,step}=bed('tank')
    step(10)
    const before=snapshot(v)
    const done=m.begin(v)
    step(20)
    m.dispose()
    await done
    expect(m.isHeld(v)).toBe(false)
    expect(snapshot(v)).toEqual(before)
    expect(cues.map(c=>c.cue)).toEqual(['materializeStart','materializeCancel'])
    v.dispose();h.world.free()
  })

  it('cancel releases at once; a vehicle removed while held is let go without touching its freed body',async()=>{
    const {h,v,m,cues,step}=bed('jet')
    step(5)
    m.begin(v);step(5);m.cancel(v)
    expect(m.isHeld(v)).toBe(false);expect(v.body.bodyType()).toBe(RAPIER.RigidBodyType.Dynamic)
    const done=m.begin(v);step(5)
    v.dispose()
    m.fixedUpdate(FIXED_DT)
    await done
    expect(m.isMaterializing(v)).toBe(false)
    expect(cues.map(c=>c.cue)).toEqual(['materializeStart','materializeCancel','materializeStart','materializeCancel'])
    expect(cues.at(-1)?.y).toBeCloseTo(cues.at(-2)!.y,5)
    h.world.free()
  })

  it('hold: false plays the cues and leaves the body to whoever owns it',()=>{
    const {h,v,m,cues,step}=bed('hovercraft')
    step(10)
    const type=v.body.bodyType()
    m.begin(v,{hold:false,holdSeconds:.5})
    expect(m.isHeld(v)).toBe(false);expect(m.isMaterializing(v)).toBe(true);expect(v.body.bodyType()).toBe(type)
    step(31)
    expect(m.isMaterializing(v)).toBe(false)
    expect(cues.map(c=>c.cue)).toEqual(['materializeStart','materializeRelease'])
    v.dispose();h.world.free()
  })

  it('holds above liquid when the liquid is higher than the ground',()=>{
    const {h,v,m,step}=bed('buggy')
    ;(h.terrain as {liquidHeightAt?:(x:number,z:number)=>number}).liquidHeightAt=()=>4
    step(2)
    m.begin(v,{hover:1})
    step(5)
    expect(v.body.translation().y).toBeCloseTo(4+restHeight(v)+1,5)
    v.dispose();h.world.free()
  })
})

describe('materialize cloud',()=>{
  it('gathers during the hold, billows out on release, and is hidden once it has thinned away',()=>{
    const {h,v,m,step}=bed('buggy')
    step(5)
    const cloud=m.cloud
    expect(cloud.mesh.parent).toBe(h.game.scene)
    expect(cloud.mesh.visible,'no draw call before').toBe(false)
    m.begin(v,{holdSeconds:HOLD})
    // A frame per step, as at 60 Hz.
    const frame=()=>{step(1);m.update(FIXED_DT)}
    for(let i=0;i<3;i++)frame()
    const early=cloud.emitted
    for(let i=0;i<12;i++)frame()
    const gathered=cloud.emitted
    // Fade in: slower emission over the first 0.2 s than once gathered.
    expect(gathered-early).toBeGreaterThan(early*2)
    expect(cloud.mesh.visible).toBe(true)
    while(m.isHeld(v))frame()
    const atRelease=cloud.emitted
    expect(atRelease-gathered).toBeGreaterThan(0)
    for(let i=0;i<30;i++)frame()
    expect(cloud.emitted,'nothing more after the release burst').toBeLessThanOrEqual(atRelease+Math.ceil(cloud.capacity*.35))
    for(let i=0;i<60;i++)frame()
    expect(cloud.mesh.visible,'hidden again once every particle has died').toBe(false)
    m.dispose()
    expect(cloud.mesh.parent).toBeNull()
    v.dispose();h.world.free()
  })

  it('builds its batch at construction, the same one every frame',()=>{
    const {h,v,m,step}=bed('tank')
    const cloud=m.cloud
    m.begin(v)
    for(let i=0;i<70;i++){step(1);m.update(FIXED_DT)}
    expect(m.cloud).toBe(cloud)
    m.dispose();v.dispose();h.world.free()
  })
})

describe('departure',()=>{
  it('plays round the vehicle without touching its body, then resolves so it can be removed',async()=>{
    const {h,v,m,cues,step}=bed('buggy')
    step(30)
    const before=snapshot(v),at=v.body.translation()
    let done=false
    const leaving=m.depart(v,{holdSeconds:.5}).then(()=>{done=true})
    for(let i=0;i<10;i++){step(1);m.update(FIXED_DT)}
    expect(m.isMaterializing(v)).toBe(true)
    expect(v.body.translation().x).toBeCloseTo(at.x,1)
    for(let i=0;i<30;i++){step(1);m.update(FIXED_DT)}
    await leaving
    expect(done).toBe(true)
    expect(snapshot(v).type).toBe(before.type)
    expect(v.object.userData.materializing).toBeUndefined()
    // It ends in the vehicle's light, not with the arrival's release.
    expect(cues.map(c=>c.cue)).not.toContain('materializeRelease')
    m.dispose();v.dispose();h.world.free()
  })
})

describe('departure interrupted',()=>{
  it('lets the same vehicle arrive again during its departure, without error, and ends as an arrival',async()=>{
    const {h,v,m,step}=bed('buggy')
    step(30)
    const leaving=m.depart(v,{holdSeconds:1})
    for(let i=0;i<10;i++){step(1);m.update(FIXED_DT)}
    const arriving=m.begin(v,{hold:false,holdSeconds:.4})
    for(let i=0;i<40;i++){step(1);m.update(FIXED_DT)}
    await Promise.all([leaving,arriving])
    expect(m.isMaterializing(v)).toBe(false)
    expect(Number.isFinite(v.body.translation().y)).toBe(true)
    m.dispose();v.dispose();h.world.free()
  })
})

describe('preparing every look ahead',()=>{
  it('shows hidden parts and every detail look to the compiler, then restores them',async()=>{
    const {h,v}=bed('buggy')
    const hidden=new T.Mesh(new T.BoxGeometry(),new T.MeshBasicMaterial());hidden.visible=false
    v.object.add(hidden)
    const distances:number[]=[]
    ;(v.object.userData.registerVehicleDetail as (fn:(d:number)=>void)=>void)(d=>distances.push(d))
    const seen:boolean[]=[]
    await v.prepareLooks(async object=>{seen.push(hidden.visible&&object===v.object)})
    // Near, the middle level (plain paint), far (Vehicle.prepareLooks), in that order.
    expect(seen.length).toBeGreaterThanOrEqual(3);expect(seen.every(Boolean)).toBe(true)
    const looks=distances.slice(0,seen.length)
    expect(looks[0]).toBe(0);expect(looks[looks.length-1]).toBe(1e4)
    const d=detailDistances()
    expect(looks.some(x=>x>d.near*(1+DETAIL_HYSTERESIS)&&x<d.far)).toBe(true)
    expect(hidden.visible).toBe(false)
    v.dispose();h.world.free()
  })
})

describe('arrival level',()=>{
  it('warms the same volume materials a real arrival uses at the destination preset',async()=>{
    const {params}=await import('../../shared/params')
    const before=params.get('gfx.quality')!.value
    const h=harness(), m=new Materialize(h.game,h.terrain)
    const materials=()=>Array.from(m.precompileFirstMeshes(),mesh=>mesh.material)
    try{
      for(const destination of [0,1,2,3,4,5] as const){
        params.set('gfx.quality',destination<3?5:2)
        const active=materials()
        let covered:typeof active=[]
        m.drawReliefEffects(()=>{covered=materials()},destination)
        expect(materials()).toEqual(active)
        params.set('gfx.quality',destination)
        const live=materials()
        expect(live.length).toBeGreaterThan(0)
        live.forEach((material,i)=>expect(covered[i]).toBe(material))
        m.drawReliefEffects(()=>materials().forEach((material,i)=>expect(material).toBe(live[i])))
      }
    }finally{m.dispose();h.world.free();params.set('gfx.quality',before)}
  })
  it('gives the phone profile the standard arrival with its light on the ground (#1029)',async()=>{
    const {arrivalLevel}=await import('../../src/vehicles/effects/Materialize')
    const {presetCell}=await import('../../src/core/quality')
    // The full cloud measured over a phone's budget, so its profile stops at the standard one.
    for(const level of [0,1,2,3,4,5] as const){
      expect(arrivalLevel(Number(presetCell('materialize.detail',level,'mobile')))).toBeLessThanOrEqual(1)
    }
    expect(arrivalLevel(Number(presetCell('materialize.detail',5,'desktop')))).toBe(2)
    // A phone at its usual levels is lit from below as a desktop at High is.
    for(const level of [2,3,4,5] as const)expect(presetCell('materialize.groundFlash',level,'mobile')).toBe(1)
    expect(presetCell('materialize.groundFlash',3,'desktop')).toBe(1)
    expect(arrivalLevel(Number.NaN)).toBe(0);expect(arrivalLevel(9)).toBe(2)
  })
  it('only ever brightens the light column by day, and holds its level as the exposure moves (#1029)',async()=>{
    const {columnDayGain,COLUMN_DAY_LEVEL}=await import('../../src/vehicles/effects/materializeParams')
    // Whatever the daytime exposure, the column shows at the same level: gain times exposure is constant.
    for(const exposure of [.2,.3,.5])expect(columnDayGain(exposure,1)*exposure).toBeCloseTo(COLUMN_DAY_LEVEL,6)
    // A bright exposure, a switched-off lift and a bad value never darken it.
    for(const exposure of [1,2.3,Number.NaN,0,-1])expect(columnDayGain(exposure,1)).toBeGreaterThanOrEqual(1)
    expect(columnDayGain(.24,0)).toBe(1)
    expect(columnDayGain(2.3,1)).toBe(1)
  })
  it('keeps the light column as slender on an upright phone as on a landscape screen (#1029)',async()=>{
    const {columnAspectScale,COLUMN_MIN_SHARE,COLUMN_REFERENCE_ASPECT}=await import('../../src/vehicles/effects/materializeParams')
    // Every landscape view keeps the column it had.
    for(const aspect of [COLUMN_REFERENCE_ASPECT,16/10,16/9,915/412,3.5])expect(columnAspectScale(aspect,1)).toBe(1)
    // Upright, its share of the screen's width holds: the width falls with the aspect.
    const tall=columnAspectScale(.6,1)
    expect(tall).toBeCloseTo(.6/COLUMN_REFERENCE_ASPECT,6)
    expect(columnAspectScale(412/915,1)).toBeLessThan(tall)
    expect(columnAspectScale(.01,1)).toBeCloseTo(COLUMN_MIN_SHARE,9)
    // Off, and for a view with no shape, it is the column as shipped.
    expect(columnAspectScale(.45,0)).toBe(1)
    for(const bad of [Number.NaN,0,-1,Infinity])expect(columnAspectScale(bad,1)).toBe(1)
  })
})

describe('the scene\'s lights',()=>{
  // Three includes visible lights in lit materials’ shader keys. Adding, removing or hiding
  // a light during play can rebuild shaders across the scene.
  it('keeps the same scene lights across quality changes, arrivals and departures',async()=>{
    const {params}=await import('../../shared/params')
    const before=params.get('gfx.level')!.value
    try{
      params.set('gfx.level',2)
      const {h,v,m,step}=bed('buggy')
      const sun=new T.DirectionalLight()
      h.game.scene.add(sun)
      const lights=()=>{const ids:number[]=[];h.game.scene.traverseVisible(o=>{if((o as T.Light).isLight)ids.push(o.id)});return ids.sort().join()}
      const frame=()=>{step();m.update(FIXED_DT)}
      frame()
      const idle=lights()
      expect(idle).toContain(String(sun.id))
      let arrived=false
      void m.begin(v,{holdSeconds:HOLD}).then(()=>{arrived=true})
      for(const level of [1,2]){params.set('gfx.level',level);frame();expect(lights()).toBe(idle)}
      for(let i=0;i<HOLD_STEPS*4&&!arrived;i++){frame();expect(lights()).toBe(idle);await Promise.resolve()}
      for(let i=0;i<120;i++){frame();expect(lights()).toBe(idle)}
      let gone=false
      void m.depart(v).then(()=>{gone=true})
      for(let i=0;i<HOLD_STEPS*4&&!gone;i++){frame();expect(lights()).toBe(idle);await Promise.resolve()}
      for(let i=0;i<120;i++){frame();expect(lights()).toBe(idle)}
      expect(arrived&&gone).toBe(true)
      m.dispose();v.dispose();h.world.free()
    }finally{params.set('gfx.level',before)}
  })
})

describe('wall-clock bounds',()=>{
  it('lets go of an arriving vehicle within its hold plus WALL_SLACK of real time at 5 fps',async()=>{
    const {WALL_SLACK}=await import('../../src/vehicles/effects/Materialize')
    const {h,v,m,step}=bed('buggy')
    step(5)
    let wall=1000
    const clock=vi.spyOn(performance,'now').mockImplementation(()=>wall)
    try{
      m.begin(v,{holdSeconds:HOLD})
      // 5 fps: 200 ms of real time a frame, but at most five 20 ms physics steps (Game.frame).
      let released=-1
      for(let frame=0;frame<20&&released<0;frame++){
        wall+=200;step(5);m.update(.2)
        if(!m.isHeld(v))released=(wall-1000)/1000
      }
      expect(released).toBeGreaterThan(0)
      expect(released).toBeLessThanOrEqual(HOLD+WALL_SLACK+.2)
      expect(v.object.userData.materializing).toBeUndefined()
    }finally{clock.mockRestore()}
    m.dispose();v.dispose();h.world.free()
  })
})

/**
 * Arriving on a world (issue 423): the vehicle starts to materialize while the camera is still
 * on its way in, and stays light (its X-ray state) for longer. What must stay true: the early
 * start never lets the vehicle go later than it would have been, it is never left part
 * resolved, and with both settings at 0 the arrival is the shipped one.
 */
describe('an arrival that starts before the camera lands',()=>{
  it('is due once the descent has no more than the lead left, and gets that much lead',()=>{
    const length=2400,lead=1.6
    // Early in the descent it waits; from the lead point on it is due, with what is left as its lead.
    expect(arrivalLeadDue(0,length,lead)).toBe(-1)
    expect(arrivalLeadDue(.3,length,lead)).toBe(-1)
    expect(arrivalLeadDue(.34,length,lead)).toBeCloseTo(.66*2.4,6)
    expect(arrivalLeadDue(.9,length,lead)).toBeCloseTo(.24,6)
    let fired=-1
    for(let ms=0;ms<=length&&fired<0;ms+=16)if(arrivalLeadDue(ms/length,length,lead)>=0)fired=ms
    // Within a frame of the lead point, and never after the camera has landed.
    expect(length-fired).toBeLessThanOrEqual(lead*1000)
    expect(length-fired).toBeGreaterThan(lead*1000-17)
  })

  it('a descent shorter than the lead starts it at once; no lead or no descent is the shipped arrival',()=>{
    expect(arrivalLeadDue(0,900,1.6)).toBeCloseTo(.9,6)
    // No lead set: not due until the camera has landed, then with no lead.
    for(const t of[0,.5,.99])expect(arrivalLeadDue(t,2400,0)).toBe(-1)
    expect(arrivalLeadDue(1,2400,0)).toBe(0)
    expect(arrivalLeadDue(1,2400,1.6)).toBe(0)
    // A skipped descent has no length: it ends at once, with no lead.
    expect(arrivalLeadDue(1,0,1.6)).toBe(0)
    for(const bad of[Number.NaN,-3])expect(arrivalLeadDue(.5,2400,bad)).toBe(-1)
  })

  it('holds the vehicle longer by the lead, so it is let go no later than before',async()=>{
    const {h,v,m,step}=bed('buggy')
    v.isLocal=true
    const lead=1.6,leadSteps=Math.round(lead/FIXED_DT)
    const done=m.begin(v,{stagedArrival:true,holdSeconds:HOLD})
    step(30)
    m.revealArrival(v,lead)
    // Still held and still pinned through the lead and nearly all the hold.
    step(leadSteps+HOLD_STEPS-2)
    expect(m.isHeld(v)).toBe(true)
    expect(v.object.userData.materializing).toBe(true)
    // Let go by the time the lead and the hold have passed: at the moment the shipped arrival, started
    // when the camera landed (a lead later), would have let it go.
    step(3)
    await done
    expect(m.isMaterializing(v)).toBe(false)
    expect(v.body.isDynamic()).toBe(true)
    expect(v.object.visible).toBe(true)
    m.dispose();v.dispose();h.world.free()
  })

  it('with no lead the hold is the shipped length, and a broken lead is no lead',async()=>{
    for(const lead of[0,undefined,Number.NaN,-2]){
      const {h,v,m,step}=bed('buggy')
      const done=m.begin(v,{stagedArrival:true,holdSeconds:HOLD})
      m.revealArrival(v,lead as number)
      step(HOLD_STEPS-2)
      expect(m.isHeld(v)).toBe(true)
      step(3)
      await done
      expect(m.isMaterializing(v)).toBe(false)
      m.dispose();v.dispose();h.world.free()
    }
  })
})

describe('the X-ray share of a materialization',()=>{
  it('keeps the vehicle wholly light for that share, then resolves it completely',()=>{
    for(const share of[.25,.5,.85]){
      for(let i=0;i<=20;i++){const p=share*i/20;expect(scanProgress(p,share)).toBe(0)}
      expect(scanProgress(1,share)).toBe(1)
      let previous=0
      for(let p=0;p<=1.0001;p+=.01){
        const s=scanProgress(Math.min(1,p),share)
        expect(s).toBeGreaterThanOrEqual(previous-1e-12)
        expect(s).toBeLessThanOrEqual(1)
        previous=s
      }
    }
  })

  it('at 0 is the shipped scan, and is bounded for any input',()=>{
    for(const p of[0,.2,.5,.9,1])expect(scanProgress(p,0)).toBeCloseTo(p,12)
    // Whatever it is given, it ends resolved: a vehicle is never let go half light.
    for(const share of[-1,0,.5,.85,.99,5,Number.NaN])expect(scanProgress(1,share)).toBe(1)
    for(const p of[-1,2,Number.NaN])for(const share of[0,.5]){const s=scanProgress(p,share);expect(s).toBeGreaterThanOrEqual(0);expect(s).toBeLessThanOrEqual(1)}
  })

  it('ships on by default in production and beta',()=>{
    expect(materializeArrivalLead.def.default).toBeGreaterThan(0)
    expect(materializeXray.def.default).toBeGreaterThan(0)
    expect(materializeXray.def.default).toBeLessThan(1)
  })
})
