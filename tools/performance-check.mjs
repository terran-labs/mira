/** Raw acceptance matrix, separate from recommendation eligibility. Run through absolute heavy. */
import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
export const MATRIX_SCENES = ['lobby', 'spawn', 'water', 'mixedbots', 'twohumans']
/** Quality levels 0 Minimal to 5 Cinematic. PERFORMANCE_TIERS narrows a run, for example 0,2,4. */
export const MATRIX_TIERS = [0, 1, 2, 3, 4, 5]
export const DRIVE_SECONDS = 60
export const MIN_FULL_MATRIX_TIMEOUT_S = 5400

const LIMITATIONS_NOTE = 'Frame intervals count only in cells whose blank-page controls before and after both paced near the expected refresh. Instrumented shared-host desktop; CPU submission is not GPU execution; hand-set level cells do not validate weak hardware.'

/** Parse a shard selector `k/n` (1-based index out of n shards). */
export function parseShard(spec) {
  const m = /^(\d+)\/(\d+)$/.exec(String(spec ?? '').trim())
  if (!m) throw new Error(`Invalid shard "${spec}": expected k/n (for example 1/3)`)
  const index = Number(m[1]), total = Number(m[2])
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || index < 1 || index > total) {
    throw new Error(`Invalid shard "${spec}": requires 1 <= k <= n`)
  }
  return { index, total }
}

/** Enumerate matrix cells in canonical order, optionally sliced to one disjoint shard. */
export function selectMatrixCells(tiers = MATRIX_TIERS, scenes = MATRIX_SCENES, shard = null) {
  const all = []
  for (const tier of tiers) {
    for (const scene of scenes) all.push({ tier, scene, id: `${scene}-tier${tier}` })
  }
  if (!shard) return all
  const start = Math.floor(((shard.index - 1) * all.length) / shard.total)
  const end = Math.floor((shard.index * all.length) / shard.total)
  return all.slice(start, end)
}

/**
 * Guard large matrix runs (>= 15 cells) against heavy.sh's 1800 s default timeout,
 * which silently truncated 30-cell runs at 17 of 30. Allows explicit >= 5400 s, 0, or smaller shards.
 */
export function checkMatrixTimeout(cellCount, env = process.env, { allowShortTimeout = false } = {}) {
  const raw = env.MIRA_HEAVY_TIMEOUT_S ?? env.SYN3H_HEAVY_TIMEOUT_S // rename-keep
  if (cellCount < 15 || allowShortTimeout) {
    return { ok: true, timeoutS: raw !== undefined && /^\d+$/.test(String(raw).trim()) ? Number(raw) : undefined }
  }
  if (raw === undefined || String(raw).trim() === '') {
    return {
      ok: false,
      reason: `${cellCount}-cell matrix needs an explicit heavy timeout (MIRA_HEAVY_TIMEOUT_S=7200) or smaller shards (--shard 1/3, 2/3, 3/3) so heavy.sh does not cut it off at 1800 s`,
    }
  }
  const trimmed = String(raw).trim()
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, reason: `MIRA_HEAVY_TIMEOUT_S must be a non-negative integer, got ${JSON.stringify(raw)}` }
  }
  const timeoutS = Number(trimmed)
  if (timeoutS > 0 && timeoutS < MIN_FULL_MATRIX_TIMEOUT_S) {
    return {
      ok: false,
      timeoutS,
      reason: `MIRA_HEAVY_TIMEOUT_S=${timeoutS} is too short for ${cellCount} cells (minimum ${MIN_FULL_MATRIX_TIMEOUT_S} s, or split via --shard 1/3 .. 3/3)`,
    }
  }
  return { ok: true, timeoutS }
}

/** Compact one persisted cell record to the brief summary stored in results.json. */
function toBriefRow(row) {
  const { raw: _raw, guestRaw: _guest, pacing, ...rest } = row
  if (!pacing) return rest
  const compactSide = (side) => (side ? { ...side, gaps: undefined } : side)
  return { ...rest, pacing: { ...pacing, before: compactSide(pacing.before), after: compactSide(pacing.after) } }
}

/**
 * Rebuild `<outDir>/results.json` atomically from per-cell `<id>.json` files on disk.
 * Preserves completed cells even after single-cell failures or interrupted jobs.
 */
export function mergeMatrixResults(outDir, allCells = selectMatrixCells(), meta = {}, { write = true } = {}) {
  const results = []
  const errors = []
  for (const cell of allCells) {
    const file = join(outDir, `${cell.id}.json`)
    if (!existsSync(file)) continue
    let row
    try {
      row = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      errors.push({ cell: cell.id, type: 'artifact', message: `Could not read ${cell.id}.json: ${error.message}` })
      continue
    }
    const brief = toBriefRow(row)
    results.push(brief)
    if (Array.isArray(brief.errors)) errors.push(...brief.errors)
  }
  const summary = {
    source: meta.source ?? null,
    headed: Boolean(meta.headed),
    scenes: meta.scenes ?? [...new Set(allCells.map((c) => c.scene))],
    tiers: meta.tiers ?? [...new Set(allCells.map((c) => c.tier))],
    driveSeconds: meta.driveSeconds ?? DRIVE_SECONDS,
    expected: allCells.length,
    completed: results.length,
    gatePassed: results.filter((r) => r.gate).length,
    failedCells: results.filter((r) => (r.errors?.length ?? 0) > 0).length,
    unqualifiedCells: results.filter((r) => !r.intervalsQualified).length,
    results,
    errors,
    roomLog: meta.roomLog ?? '',
    expectedRefreshMs: meta.expectedRefreshMs ?? null,
    limitations: LIMITATIONS_NOTE,
    updatedAt: new Date().toISOString(),
  }
  if (write) {
    const dest = join(outDir, 'results.json')
    const tmp = `${dest}.tmp.${process.pid}`
    writeFileSync(tmp, JSON.stringify(summary, null, 2))
    renameSync(tmp, dest)
  }
  return summary
}

/** Invalid/hidden observations stay in the artifact and prevent an unqualified gate pass. */
export function summarizeFrames(frames) {
  const valid = frames.filter(f => Number.isFinite(f.frameMs) && f.frameMs > 0)
  const sorted = valid.map(f => f.frameMs).sort((a,b) => a-b)
  const at = q => sorted[Math.min(sorted.length-1,Math.floor(sorted.length*q))] ?? null
  const over2x = valid.filter(f => f.frameMs > 2*f.targetBudgetMs).length
  return { frames:frames.length, invalid:frames.length-valid.length, hidden:frames.filter(f=>f.hidden).length,
    p50:at(.5),p99:at(.99),max:sorted.at(-1)??null,over1000:valid.filter(f=>f.frameMs>1000).length,over2x,
    noFrameOver2x:frames.length>0&&valid.length===frames.length&&frames.every(f=>!f.hidden&&Number.isFinite(f.targetBudgetMs)&&f.targetBudgetMs>0)&&over2x===0 }
}

export const CONTROL_MS = 3000
/** Runs inside a blank page: raw requestAnimationFrame gaps with no game work at all. */
export function measureRafGaps(durationMs) {
  return new Promise(resolve=>{const gaps=[];let last=performance.now();const end=last+durationMs
    const tick=now=>{gaps.push(now-last);last=now;if(now<end)requestAnimationFrame(tick);else resolve(gaps.slice(1))}
    requestAnimationFrame(tick)})
}

/**
 * Pacing validity of one blank-page control. A browser that cannot deliver blank frames near the
 * display refresh cannot say anything about game frame intervals, so those intervals are unqualified.
 * Valid: median within 20% of the expected interval, p95 at most 1.5 times it, and at least 80% of
 * the frames the window should hold.
 */
export function judgePacing(gaps, expectedMs, durationMs = CONTROL_MS) {
  const sorted=gaps.filter(g=>Number.isFinite(g)&&g>0).sort((a,b)=>a-b)
  const at=q=>sorted[Math.min(sorted.length-1,Math.floor(sorted.length*q))]??null
  const p50=at(.5),p95=at(.95),reasons=[]
  if(!(expectedMs>0))reasons.push('no expected refresh interval')
  if(sorted.length!==gaps.length||sorted.length===0)reasons.push('empty or invalid gaps')
  else{
    if(sorted.length<.8*durationMs/expectedMs)reasons.push(`only ${sorted.length} frames in ${durationMs} ms`)
    if(Math.abs(p50-expectedMs)>.2*expectedMs)reasons.push(`median ${p50.toFixed(1)} ms is not within 20% of ${expectedMs.toFixed(1)} ms`)
    if(p95>1.5*expectedMs)reasons.push(`p95 ${p95.toFixed(1)} ms exceeds 1.5 times ${expectedMs.toFixed(1)} ms`)
  }
  return {frames:sorted.length,p50,p95,max:sorted.at(-1)??null,expectedMs,valid:reasons.length===0,reasons,gaps}
}

/** Injected before application modules; Object.assign(window,{mira}) occurs before game.start. */
export function installRawCollector(options = {}) {
  const gpuRequested=Boolean(options?.gpuTimestamps)
  const raw={frames:[],phase:'startup',events:[],asyncNodeBuilds:[],gpuTiming:{enabled:gpuRequested,supported:false,samples:[],error:null},initial:null,overflow:false}
  window.performanceMatrix=raw
  let value,hooked=false
  Object.defineProperty(window,'mira',{configurable:true,get:()=>value,set:s=>{
    value=s
    const g=s?.game,q=g?.quality,r=g?.renderer,b=r?.backend
    // Wait for the post-renderer assignment: src/main.ts assigns a partial lobby window.mira first.
    if(hooked||!g||!q||!b)return
    hooked=true
    const device=b.device,info=device?.adapterInfo
    let sampleGpu=false
    if(gpuRequested){
      try{
        sampleGpu=Boolean(r.hasFeature?.('timestamp-query')||b.gl?.getExtension?.('EXT_disjoint_timer_query_webgl2'))
        if(sampleGpu)b.trackTimestamp=true
      }catch(error){
        raw.gpuTiming.error=String(error)
      }
    }
    raw.gpuTiming.supported=sampleGpu
    let pendingGpu=false,lastGpuFrame=-1
    const settings=()=>({level:q.governor.level,rung:q.governor.rung,auto:q.governor.auto,levelPinned:q.governor.levelPinned,settings:{...q.governor.settings},targetMs:q.governor.targetMs})
    raw.initial={at:performance.now(),firstFrameMs:g.performance.firstFrameMs,qualityState:q.getQualityState?.()??null,adapterProbe:q.adapterProbe,quality:settings(),backend:g.backend,
      hardware:{userAgent:navigator.userAgent,touchPoints:navigator.maxTouchPoints,memoryGB:navigator.deviceMemory??null,adapter:info?{vendor:info.vendor,architecture:info.architecture,description:info.description}:null,maxTextureSize:device?.limits.maxTextureDimension2D??null},
      viewport:[innerWidth,innerHeight],buffer:[g.canvas.width,g.canvas.height],devicePixelRatio,storage:{quality:(()=>{try{return localStorage.getItem('mira.quality.v2')}catch{return null}})()}}
    let renderCpuMs=0,pipelineMs=0,pipelines=0,uploads=0,uploadCpuMs=0
    let nodeBuildMs=0,nodeBuilds=[],shaderStageCalls=0,shaderStageSubmissionMs=0
    // Installed only in the injected collector. Time graph construction on cache misses,
    // including fallback materials. Builder allocation alone misses this work.
    const createBuilder=b.createNodeBuilder?.bind(b)
    raw.initial.nodeBuildTracking=Boolean(createBuilder)
    if(createBuilder)b.createNodeBuilder=(...args)=>{
      const builder=createBuilder(...args)
      const build=builder?.build
      if(typeof build==='function'){
        builder.build=function(...buildArgs){
          const start=performance.now()
          try{return build.apply(this,buildArgs)}
          finally{
            const ms=performance.now()-start
            nodeBuildMs+=ms
            nodeBuilds.push({ms,phase:raw.phase,materialId:this.material?.id??null,
              material:this.material?.name||this.material?.type||null,object:this.object?.name||null})
          }
        }
      }
      // Async compilation yields between stages. Record its interval separately
      // so scheduler waits cannot inflate synchronous CPU time on a hitch frame.
      const buildAsync=builder?.buildAsync
      if(typeof buildAsync==='function'){
        builder.buildAsync=async function(...buildArgs){
          const event={start:performance.now(),end:null,phase:raw.phase,materialId:this.material?.id??null}
          raw.asyncNodeBuilds.push(event)
          try{return await buildAsync.apply(this,buildArgs)}
          finally{event.end=performance.now()}
        }
      }
      return builder
    }
    const wrap=(object,key,done)=>{if(typeof object?.[key]!=='function')return;const original=object[key].bind(object);object[key]=(...args)=>{const t=performance.now();try{return original(...args)}finally{done(performance.now()-t)}}}
    wrap(g.postChain??r,'render',ms=>renderCpuMs+=ms)
    // WebGL compiles individual shaders here before linking the pipeline.
    // WebGPU creates shader modules here before requesting the pipeline.
    wrap(b,'createProgram',ms=>{shaderStageCalls++;shaderStageSubmissionMs+=ms})
    wrap(b,'createRenderPipeline',ms=>{pipelineMs+=ms;pipelines++})
    // Existing backend method only. Counts CPU submission calls, not GPU transfer completion.
    wrap(b,'updateTexture',ms=>{uploadCpuMs+=ms;uploads++})
    const original=q.frame.bind(q)
    q.frame=(m,judge)=>{
      const before=performance.now(),effective=settings()
      const row={...m,at:before,phase:raw.phase,hidden:document.hidden,judge,quality:effective,targetBudgetMs:effective.targetMs,renderCpuMs,pipelineMs,pipelines,uploads,uploadCpuMs,
        camera:{...g.camera.position},waterDepth:s.terrain?.liquidKindAt?.(g.camera.position.x,g.camera.position.z)==='water'?s.terrain.liquidHeightAt(g.camera.position.x,g.camera.position.z)-g.camera.position.y:null,sceneNodes:{fog:g.scene.fogNode?.uuid??null,background:g.scene.backgroundNode?.uuid??null,environment:g.scene.environmentNode?.uuid??null},position:s.player?.body?{...s.player.body.translation()}:null,bots:s.bots?.vehicles?.length??0,remotes:window.miraNet?.remotes.size??0}
      row.gameFrame=g.frames
      row.rendererFrame=r.info?.frame??null
      // Includes shadow and post draws performed through three's renderer.
      // Driver-internal passes such as texture resolves are outside this counter.
      row.rendererCalls=r.info?.render?.frameCalls??null
      if(sampleGpu&&!pendingGpu&&!raw.gpuTiming.error&&row.rendererCalls>0&&typeof r.resolveTimestampsAsync==='function'){
        pendingGpu=true
        r.resolveTimestampsAsync('render').then(ms=>{
          const frame=b.getTimestampFrames?.('render')?.at?.(-1)??row.rendererFrame
          if(Number.isFinite(ms)&&ms>0&&frame!=null&&frame>lastGpuFrame){
            raw.gpuTiming.samples.push({frame,ms})
            lastGpuFrame=frame
          }
        }).catch(error=>{raw.gpuTiming.error=String(error)}).finally(()=>{pendingGpu=false})
      }
      row.shaderStageCalls=shaderStageCalls
      row.shaderStageSubmissionMs=shaderStageSubmissionMs
      shaderStageCalls=shaderStageSubmissionMs=0
      row.nodeBuildMs=nodeBuildMs
      row.nodeBuilds=nodeBuilds
      nodeBuildMs=0
      nodeBuilds=[]
      original(m,judge);row.telemetryMs=performance.now()-before
      if(raw.frames.length<100000)raw.frames.push(row);else raw.overflow=true
      renderCpuMs=pipelineMs=pipelines=uploads=uploadCpuMs=0
      if(raw.phase==='crossings'&&raw.crossing){
        const c=raw.crossing,index=Math.floor((performance.now()-c.start)/5000),above=index%2===0
        const surface=s.terrain.liquidHeightAt(c.x,c.z),position=g.camera.position.clone().set(c.x,surface+(above?3:-3),c.z)
        s.camera.setCinematicPose(position,position.clone().add({x:0,y:0,z:-15}))
        if(index!==c.index){c.index=index;raw.events.push({type:'requested-water-crossing',at:performance.now(),above,index})}
      }
      if(raw.phase==='measurement'&&raw.drive){
        const elapsed=(performance.now()-raw.driveStart)/1000
        g.input.external.y=.65;g.input.external.x=.18*Math.sin(elapsed*Math.PI/10)
      }
    }
    raw.settings=settings
  }})
  document.addEventListener('visibilitychange',()=>raw.events.push({at:performance.now(),type:'visibility',hidden:document.hidden}))
}

function parseCliArgs(argv) {
  const opts = {
    out: '',
    resume: process.env.PERFORMANCE_RESUME === '1',
    shard: process.env.PERFORMANCE_SHARD || '',
    merge: false,
    failFast: process.env.PERFORMANCE_FAIL_FAST === '1',
    allowShortTimeout: false,
    driveSeconds: Number(process.env.PERFORMANCE_DRIVE_SECONDS ?? DRIVE_SECONDS),
  }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--resume') opts.resume = true
    else if (a === '--merge') opts.merge = true
    else if (a === '--fail-fast') opts.failFast = true
    else if (a === '--allow-short-timeout') opts.allowShortTimeout = true
    else if (a === '--shard') opts.shard = argv[++i] ?? ''
    else if (a.startsWith('--shard=')) opts.shard = a.slice('--shard='.length)
    else if (a === '--drive') opts.driveSeconds = Number(argv[++i] ?? DRIVE_SECONDS)
    else if (a.startsWith('--drive=')) opts.driveSeconds = Number(a.slice('--drive='.length))
    else if (!a.startsWith('--') && !opts.out) opts.out = a
    else throw new Error(`Unknown option: ${a}`)
  }
  return opts
}

function matrixExitCode(summary) {
  if (summary.completed < summary.expected || summary.failedCells > 0 || summary.errors.length > 0) return 1
  if (summary.unqualifiedCells > 0) return 3
  if (summary.gatePassed < summary.completed) return 2
  return 0
}

async function main() {
  const {chromium}=await import('playwright-core'),{createServer:createVite}=await import('vite'),{createServer}=await import('node:net')
  const {spawn,execFileSync}=await import('node:child_process'),{mkdir,writeFile,appendFile}=await import('node:fs/promises'),{loadavg}=await import('node:os')
  // A private Vite dependency cache for this run (vite.config.ts cacheDir): the shared one under
  // node_modules is re-optimized by other lanes' dev servers, which timed out shell.playing.
  if(!process.env.MIRA_VITE_CACHE){const {mkdtempSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');process.env.MIRA_VITE_CACHE=mkdtempSync(join(tmpdir(),'mira-vite-cache-'))}
  const opts = parseCliArgs(process.argv.slice(2))
  assert.ok(opts.out,'Output directory required')
  assert.ok(Number.isFinite(opts.driveSeconds) && opts.driveSeconds > 0, 'driveSeconds')
  const out = opts.out
  await mkdir(out, { recursive: true })
  const source=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()
  const scenes=process.env.PERFORMANCE_SCENES?.split(',')??MATRIX_SCENES,tiers=process.env.PERFORMANCE_TIERS?.split(',').map(Number)??MATRIX_TIERS
  assert.ok(scenes.every(s=>MATRIX_SCENES.includes(s))&&tiers.every(t=>MATRIX_TIERS.includes(t)))
  // Headless Chrome paces at 60 Hz. A headed run on another display must state its refresh rate.
  const headed=process.env.PERFORMANCE_HEADED==='1'
  const expectedMs=1000/Number(process.env.PERFORMANCE_REFRESH_HZ??60);assert.ok(expectedMs>0&&Number.isFinite(expectedMs),'PERFORMANCE_REFRESH_HZ')

  const allCells = selectMatrixCells(tiers, scenes, null)
  const shard = opts.shard ? parseShard(opts.shard) : null
  const cells = selectMatrixCells(tiers, scenes, shard)
  const meta = { source, headed, scenes, tiers, driveSeconds: opts.driveSeconds, expectedRefreshMs: expectedMs }

  if (opts.merge) {
    const merged = mergeMatrixResults(out, allCells, meta)
    console.log(`Matrix summary: ${merged.completed}/${merged.expected} cells (${merged.gatePassed} gate pass, ${merged.failedCells} errors, ${merged.unqualifiedCells} unqualified)`)
    process.exitCode = matrixExitCode(merged)
    return
  }

  const remainingForTimeout = opts.resume
    ? cells.filter((c) => !existsSync(join(out, `${c.id}.json`)))
    : cells
  const timeoutCheck = checkMatrixTimeout(remainingForTimeout.length, process.env, { allowShortTimeout: opts.allowShortTimeout })
  if (!timeoutCheck.ok) {
    console.error(`performance-check: ${timeoutCheck.reason}`)
    process.exitCode = 2
    return
  }

  const freePort=()=>new Promise((resolve,reject)=>{const s=createServer();s.on('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p))})})
  const roomPort=await freePort(),port=await freePort(),origin=`http://127.0.0.1:${port}`
  process.env.MIRA_NO_ROOM_SERVER='1';process.env.VITE_SERVER_URL=`ws://127.0.0.1:${port}`
  const room=spawn(process.execPath,['--import','tsx','server/dev.ts'],{env:{...process.env,PORT:String(roomPort)},stdio:['ignore','pipe','pipe']})
  let roomLog='';room.stdout.on('data',x=>roomLog+=x);room.stderr.on('data',x=>roomLog+=x)
  let vite,browser,stopping=0
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
    process.once(sig, () => { stopping = code })
  }
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  try {
    for(let i=0;i<100;i++){try{if((await fetch(`http://127.0.0.1:${roomPort}/status`)).ok)break}catch{}if(i===99)throw Error('Room startup timeout');await pause(100)}
    vite=await createVite({server:{host:'127.0.0.1',port,strictPort:true,proxy:{'/ws':{target:`ws://127.0.0.1:${roomPort}`,ws:true},'/presence':{target:`http://127.0.0.1:${roomPort}`}}}});await vite.listen()
    // Headless Chrome paced a blank page at 67 ms here, so only a headed, vsync-on run can qualify intervals.
    browser=await chromium.launch({channel:'chrome',headless:!headed,args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist']})
    for(const {tier,scene,id} of cells){
      if(stopping)break
      const cellFile=`${out}/${id}.json`
      if(opts.resume && existsSync(cellFile)){
        try{
          const saved=JSON.parse(readFileSync(cellFile,'utf8'))
          if(saved?.id===id){console.log(`SKIP (resumed) ${id}`);continue}
        }catch{/* corrupt cell artifact: re-run */}
      }
      const context=await browser.newContext({viewport:{width:1280,height:720},deviceScaleFactor:1}),roomName=`perf${Date.now()}`
      // Blank-page control in this same browser session, alone in front, with tracing off.
      const control=async()=>{let blank;try{blank=await context.newPage();await blank.setContent('<body style="background:#123"><h1>blank</h1></body>');await blank.bringToFront()
        return judgePacing(await blank.evaluate(measureRafGaps,CONTROL_MS),expectedMs)}catch(error){return {valid:false,reasons:[`control failed: ${error}`],expectedMs,gaps:[]}}finally{await blank?.close().catch(()=>{})}}
      const pacingBefore=await control()
      const host=await context.newPage(),cdp=await context.newCDPSession(host),cellErrors=[]
      let tracing=false,guest=null
      try{
        await cdp.send('Tracing.start',{transferMode:'ReturnAsStream',categories:'devtools.timeline,v8,blink.user_timing,gpu,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,disabled-by-default-v8.gc,disabled-by-default-v8.cpu_profiler'})
        tracing=true
        const open=async(page,name)=>{
          page.on('pageerror',e=>cellErrors.push({at:Date.now(),type:'page',message:e.message}))
          page.on('console',m=>{if(m.type()==='error')cellErrors.push({at:Date.now(),type:'console',message:m.text()})})
          page.on('websocket',ws=>{if(ws.url().includes('/ws?'))assert.ok(ws.url().startsWith(`ws://127.0.0.1:${port}/ws?`),'isolated endpoint')})
          await page.addInitScript(installRawCollector)
          await page.goto(`${origin}/?room=${roomName}&name=${name}`)
          await page.waitForFunction(()=>window.mira?.shell,null,{timeout:90000})
        }
        // Enter only on the settled lobby: an Enter during the lobby's opening is dropped (a
        // product fault routed to the lobby's owner, 26 Nov 2026), and this check pressed it there.
        const play=async page=>{await page.waitForFunction(()=>document.documentElement.dataset.boot==='done'&&!window.mira?.shell?.galaxy?.opening&&!document.documentElement.dataset.opening,null,{timeout:120000});await page.waitForFunction(()=>{const l=document.querySelector('.galaxy-label.is-current');if(!l)return false;const s=getComputedStyle(l);return l.tabIndex>=0&&s.visibility==='visible'&&+s.opacity>0},null,{timeout:30000});await page.waitForTimeout(1000);await page.locator('.galaxy-label.is-current').press('Enter');await page.waitForFunction(()=>window.mira.shell.playing&&window.miraNet?.connected,null,{timeout:90000})}
        await open(host,'PerfHost')
        // Every cell starts with fresh storage and automatic detection before explicit tier choice.
        await host.evaluate(tier=>{const s=window.mira,p=window.performanceMatrix;p.phase='transition';p.events.push({at:performance.now(),type:'manual-tier',tier});s.game.quality.setAuto(false);s.game.quality.setLevel(tier)},tier)
        if(scene!=='lobby'){
          await play(host)
          await host.evaluate(async scene=>{
            const s=window.mira,p=window.performanceMatrix;p.events.push({at:performance.now(),type:'world-change',scene})
            const {applyPlanet}=await import('/src/world/planets.ts');applyPlanet(scene==='water'?'archipelago':'volcanic',49731)
            s.params.set('bots.count',scene==='mixedbots'||scene==='twohumans'?4:0)
            if(scene==='water'){
              const t=s.terrain
              for(let z=-600;z<=600;z+=20)for(let x=-600;x<=600;x+=20){
                if(t.liquidKindAt(x,z)!==null)continue
                for(const [dx,dz]of [[1,0],[-1,0],[0,1],[0,-1]]){
                  if(t.liquidKindAt(x+dx*35,z+dz*35)!=='water')continue
                  const h=t.heightAt(x,z);if(h-t.liquidHeightAt(x+dx*35,z+dz*35)>12)continue
                  s.player.teleport({x,y:h+2,z},Math.atan2(dx,-dz));return
                }
              }
              throw Error('No dry shore viewpoint')
            }
          },scene)
          if(scene==='twohumans'){guest=await context.newPage();await open(guest,'PerfGuest');await guest.evaluate(tier=>{window.mira.game.quality.setAuto(false);window.mira.game.quality.setLevel(tier)},tier);await play(guest);await host.bringToFront()}
        }
        await host.evaluate(()=>window.performanceMatrix.phase='warmup');await host.waitForTimeout(5000)
        await host.evaluate(drive=>{const p=window.performanceMatrix;p.phase='measurement';p.drive=drive;p.driveStart=performance.now()},scene!=='lobby')
        await host.waitForTimeout(opts.driveSeconds*1000)
        await host.evaluate(()=>{window.performanceMatrix.drive=false;window.performanceMatrix.phase='after';window.mira.game.input.external.y=0;window.mira.game.input.external.x=0})
        if(scene==='water'){
          await host.evaluate(()=>{
            const s=window.mira,t=s.terrain,p=window.performanceMatrix
            for(let z=-600;z<=600;z+=20)for(let x=-600;x<=600;x+=20){
              if(t.liquidKindAt(x,z)==='water'&&t.liquidHeightAt(x,z)-t.heightAt(x,z)>8){
                p.crossing={x,z,start:performance.now(),index:-1};p.phase='crossings';return
              }
            }
            throw Error('No sufficiently deep water for camera crossing fixture')
          })
          await host.waitForTimeout(30000)
          await host.evaluate(()=>{window.performanceMatrix.phase='after';window.mira.camera.clearCinematicPose()})
        }
        await host.screenshot({path:`${out}/${id}.png`})
      }catch(error){cellErrors.push({type:'harness',message:String(error)})}
      finally{
        const raw=await host.evaluate(()=>{const s=window.mira,p=window.performanceMatrix;return p?{...p,settings:undefined,final:s?{quality:p.settings(),qualityState:s.game.quality.getQualityState(),levelChanges:s.game.quality.levelChanges,memory:{...s.game.renderer.info.memory},startup:window.miraStartup}:null}:null}).catch(()=>null)
        const guestRaw=guest?await guest.evaluate(()=>{const p=window.performanceMatrix;return p?{...p,settings:undefined}:null}).catch(()=>null):null
        await writeFile(`${out}/${id}.raw.json`,JSON.stringify({raw,guestRaw},null,2))
        if(tracing){
          await writeFile(`${out}/${id}.trace.json`,'')
          const done=new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));await cdp.send('Tracing.end');const {stream}=await done
          let bytes=0
          try{while(true){const part=await cdp.send('IO.read',{handle:stream,size:1048576});const buffer=Buffer.from(part.data,part.base64Encoded?'base64':'utf8');bytes+=buffer.length;await appendFile(`${out}/${id}.trace.json`,buffer);if(bytes>1024*1024*1024)throw Error('Trace exceeds 1 GiB; matrix aborted');if(part.eof)break}}finally{await cdp.send('IO.close',{handle:stream})}
        }
        // The after control needs the game pages gone, as the before control had them not yet open.
        await guest?.close().catch(()=>{});await host.close().catch(()=>{})
        const pacingAfter=await control(),pacing={expectedMs,before:pacingBefore,after:pacingAfter,valid:pacingBefore.valid&&pacingAfter.valid}
        const phases={};for(const phase of ['startup','transition','warmup','measurement','crossings','after'])phases[phase]=summarizeFrames(raw?.frames.filter(f=>f.phase===phase)??[])
        const crossingSigns=(raw?.frames??[]).filter(f=>f.phase==='crossings'&&Number.isFinite(f.waterDepth)&&Math.abs(f.waterDepth)>.5).map(f=>Math.sign(f.waterDepth))
        const crossingChanges=crossingSigns.reduce((n,s,i)=>n+(i>0&&s!==crossingSigns[i-1]?1:0),0)
        const crossingCoverage=scene!=='water'||(crossingSigns.includes(1)&&crossingSigns.includes(-1)&&crossingChanges>=5)
        // Without two valid controls the interval summaries leave the acceptance field entirely: they
        // stay in the artifact as unqualified evidence and can never be read into a report table.
        const row={id,scene,tier,source,raw,guestRaw,pacing,intervalsQualified:pacing.valid,phases:pacing.valid?phases:null,unqualifiedPhases:pacing.valid?null:phases,crossingChanges,crossingCoverage,errors:cellErrors,load:loadavg(),gate:pacing.valid&&!!raw&&!raw.overflow&&crossingCoverage&&cellErrors.length===0&&phases.measurement.noFrameOver2x&&(scene!=='water'||phases.crossings.noFrameOver2x)}
        const cellTmp=`${cellFile}.tmp.${process.pid}`
        await writeFile(cellTmp,JSON.stringify(row,null,2))
        renameSync(cellTmp,cellFile)
        const brief=toBriefRow(row)
        console.log(JSON.stringify(brief))
        mergeMatrixResults(out,allCells,{...meta,roomLog})
        await context.close()
      }
      if(opts.failFast&&cellErrors.length){console.error(`Cell ${id} failed (--fail-fast); remaining cells not run`);break}
    }
  }finally{
    const finalSummary=mergeMatrixResults(out,allCells,{...meta,roomLog})
    console.log(`Matrix summary: ${finalSummary.completed}/${finalSummary.expected} cells (${finalSummary.gatePassed} gate pass, ${finalSummary.failedCells} errors, ${finalSummary.unqualifiedCells} unqualified)`)
    await browser?.close().catch(()=>{});await vite?.close().catch(()=>{});room.kill('SIGTERM')
    if(stopping)process.exitCode=stopping
    else if(!opts.shard){process.exitCode=matrixExitCode(finalSummary)}
    else{
      const shardSummary=mergeMatrixResults(out,cells,{...meta,roomLog},{write:false})
      process.exitCode=matrixExitCode(shardSummary)
    }
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main()
