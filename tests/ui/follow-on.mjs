import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
// Follow-on work in play, on desktop, an iPad and a phone both ways: entering a world from the
// lobby joins its own room on the room server; the Performance card and quality controls drive
// the quality controller they are given. Bugs caught: entering a world without joining its room;
// the panels' quality controls not reaching the controller.
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs follow-on
import { serverUrl } from './lib/server.mjs'
import { settledLobby } from './stateWait.mjs'
import { chromium, webkit, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
const base = serverUrl('follow-on')
await mkdir('tests/ui/artifacts/follow-on', { recursive:true })
for (const mode of (process.env.UX_VIEW ? [process.env.UX_VIEW] : ['desktop','ipad','phone','landscape'])) {
  const browser = await (mode === 'desktop' ? chromium.launch({channel:'chrome',headless:true}) : webkit.launch())
  try {
    const page = await browser.newPage(mode === 'desktop' ? {viewport:{width:1440,height:1000}} : devices[mode === 'ipad' ? 'iPad (gen 7)' : mode === 'landscape' ? 'iPhone 14 landscape' : 'iPhone 14'])
    const errors=[], sockets=[]
    page.on('pageerror',e=>errors.push(e.message)); page.on('console',m=>{if(m.type()==='error')errors.push(m.text())}); page.on('websocket',ws=>sockets.push(ws.url()))
    const room=`ux-follow-${mode}-${Date.now()}`
    await page.goto(`${base}?room=${room}`)
    const enterFromLobby = async () => {
      await settledLobby(page)
      // Pick an actually visible, on-screen world label (.is-current may be off-screen and .is-suppressed on its orbit).
      const worldId = await page.waitForFunction(() => {
        const pick = el => {
          if (!el || el.hidden || el.classList.contains('is-suppressed')) return false
          const s = getComputedStyle(el), r = el.getBoundingClientRect()
          if (s.visibility !== 'visible' || Number(s.opacity) <= 0 || r.width <= 0 || r.height <= 0) return false
          const cx = r.left + r.width / 2, cy = r.top + r.height / 2
          return cx > 4 && cx < innerWidth - 4 && cy > 4 && cy < innerHeight - 4 && document.elementFromPoint(cx, cy)?.closest('.galaxy-label') === el
        }
        const current = document.querySelector('.galaxy-label.is-current')
        if (pick(current)) return current.dataset.world
        for (const el of document.querySelectorAll('.galaxy-label:not([data-world=custom])')) if (pick(el)) return el.dataset.world
        return null
      }, null, { timeout: 30000 }).then(h => h.jsonValue())
      const chip = page.locator(`.galaxy-label[data-world="${worldId}"]`)
      if (mode === 'desktop') {
        await chip.focus(); await page.keyboard.press('Enter')
        await page.locator('.planet-card.is-pinned.is-shown .pc-enter').press('Enter')
      } else {
        // Real touch tap on a .galaxy-label must complete Galaxy.up(), release pointers, and pin the card in WebKit.
        await chip.tap()
        await page.locator('.planet-card.is-pinned.is-shown .pc-enter').waitFor({ state: 'visible', timeout: 15000 })
        assert.equal(await page.evaluate(() => mira.shell.galaxy?.pointers?.size ?? 0), 0, `${mode}: tapping a planet label releases all active galaxy pointers`)
        await page.locator('.planet-card.is-pinned.is-shown .pc-enter').tap()
      }
    }
    await enterFromLobby()
    await page.waitForFunction(()=>window.mira?.shell.playing && window.miraNet?.connected && !mira.shell.dropping,null,{timeout:120000})
    assert.ok(sockets.some(url=>url.endsWith(`/ws?room=${room}`)),'the room server started for this run, and a disposable room')
    // Fixture drives the presentation contract only. It does not claim core eligibility tests.
    await page.evaluate(async()=>{
      const {effectiveQuality}=await import('/src/core/quality.ts')
      window.fixture={listeners:new Set(),calls:{ignore:0,lower:0},snapshot:{visible:false,quality:effectiveQuality(),levelPinned:false,history:Array.from({length:140},(_,i)=>({timeMs:i*1000,frameMs:20+i%8,p50Ms:20,p90Ms:29,p95Ms:35,physicsMs:2,drawCalls:100,triangles:20000,stalls:0,frames:50})),recommendation:null,environment:{backend:'webgpu',adapter:null,memoryGB:null,maxTextureSize:null,fallbackReason:'WebGPU unavailable; using WebGL',deviceLost:null}}}
      const f=window.fixture
      f.emit=()=>{for(const listener of f.listeners)listener(f.snapshot)}
      f.source={getPerformanceSnapshot:()=>f.snapshot,subscribePerformance:listener=>{f.listeners.add(listener);listener(f.snapshot);return()=>f.listeners.delete(listener)},setDiagnosticsVisible:visible=>{f.snapshot={...f.snapshot,visible};f.emit()},ignoreRecommendation:()=>{f.calls.ignore++;f.snapshot={...f.snapshot,recommendation:null};f.emit()},lowerRecommendedTier:()=>{f.calls.lower++;return true}}
      mira.shell.configurePerformance(f.source)
      mira.shell.configurePerformance(f.source)
      // A fake quality controller: six levels, Auto, and the calls the panel makes.
      const names=['Minimal','Low','Medium','High','Cinematic','Ultra']
      f.qualityListeners=new Set();f.qualityCalls={level:[],auto:[]}
      f.qualityState=Object.freeze({level:4,name:'Cinematic',auto:true,pinned:false,rung:0,rungs:3,easing:null,ceiling:5,postTier:'full',presetIds:[],preset:{},overrides:{}})
      f.emitQuality=patch=>{f.qualityState=Object.freeze({...f.qualityState,...patch});for(const listener of f.qualityListeners)listener(f.qualityState)}
      f.quality={qualityLevels:names.map((name,index)=>({index,name})),getQualityState:()=>f.qualityState,
        setLevel:level=>{f.qualityCalls.level.push(level);f.emitQuality({level,name:names[level],pinned:true})},
        stepUp:()=>false,stepDown:()=>false,setAuto:on=>{f.qualityCalls.auto.push(on);f.emitQuality({auto:on})},clearOverride:()=>{},clearOverrides:()=>{},
        subscribeQuality:listener=>{f.qualityListeners.add(listener);listener(f.qualityState);return()=>f.qualityListeners.delete(listener)}}
      mira.shell.performancePanel.configureQuality(f.quality)
      mira.shell.performancePanel.configureQuality(f.quality)
    })
    assert.equal(await page.evaluate(()=>fixture.listeners.size),1,'reconfigure replaces subscription')
    assert.equal(await page.evaluate(()=>fixture.qualityListeners.size),1,'reconfiguring quality replaces its subscription')
    if(await page.evaluate(()=>!!document.pointerLockElement)){await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.pointerLockElement)}if(await page.locator('.inspector-toggle').isVisible()&&await page.locator('aside.world-inspector').isHidden())await page.locator('.inspector-toggle').click();await page.locator('aside.world-inspector').waitFor({state:'visible'}); await page.locator('.wi-card[data-section=performance] .wi-head').click()
    // Diagnostics are a fold in the Performance card; opening it asks the source to sample.
    await page.locator('.performance-diagnostics > summary').click()
    await page.waitForFunction(()=>fixture.snapshot.visible)
    assert.equal(await page.locator('.performance-card .performance-body').isVisible(),true)
    // Six levels from the quality source, the active one selected; choosing calls setLevel.
    const level=page.getByRole('combobox',{name:'Quality level'})
    assert.deepEqual(await level.locator('option').allInnerTexts(),['Minimal','Low','Medium','High','Cinematic','Ultra'])
    assert.equal(await level.inputValue(),'4')
    await level.selectOption('2'); assert.deepEqual(await page.evaluate(()=>fixture.qualityCalls.level),[2])
    assert.match(await page.locator('.performance-quality').innerText(),/^Pinned at Medium\b/); assert.match(await page.locator('.performance-quality-detail').innerText(),/Level pinned/)
    await page.locator('.wi-auto input').uncheck(); assert.deepEqual(await page.evaluate(()=>fixture.qualityCalls.auto),[false])
    await page.evaluate(()=>fixture.emitQuality({level:4,name:'Cinematic',auto:true,pinned:false,easing:'resolution'}))
    assert.equal(await level.inputValue(),'4'); assert.equal(await page.locator('.wi-auto input').isChecked(),true)
    assert.match(await page.locator('.performance-quality').innerText(),/^Auto\b.*resolution scaled/); assert.match(await page.locator('.performance-quality-detail').innerText(),/Level not pinned/)
    assert.equal(await page.locator('.performance-chart polyline.performance-frame-line').evaluate(el=>el.getAttribute('points').split(' ').length),120)
    assert.match(await page.locator('.performance-body').innerText(),/Unavailable/)
    assert.match(await page.locator('.performance-body').innerText(),/Fallback/)
    // Diagnostics can scroll the short landscape card. Verify the level row remains reachable.
    await page.locator('.wi-level').scrollIntoViewIfNeeded()
    const fit=await page.locator('.wi-level').evaluate(el=>{const r=el.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})
    assert.ok(fit,'level row inside viewport')
    // Every card open at once is a desktop (non-touch) state; touch devices (iPad and phone) use single-panel mode (Shell.ts singlePanel).
    if(mode==='desktop')for(const head of await page.locator('aside.world-inspector .wi-head').all())await head.click()
    // Headers are finger-sized now, so on touch/compact layouts the stack may scroll; what matters is that
    // with the diagnostics open every card header can still be reached on desktop and nothing scrolls sideways.
    await page.waitForFunction(()=>!document.querySelector('aside.world-inspector .wi-cards').getAnimations({subtree:true}).some(a=>a.playState==='running'))
    const reach=await page.evaluate(()=>{const stack=document.querySelector('aside.world-inspector .wi-cards');const all=[...stack.querySelectorAll('.wi-head')].every(el=>{el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect(),s=stack.getBoundingClientRect();return r.top>=s.top-1&&r.bottom<=s.bottom+1});stack.scrollTop=0;return{all,sideways:stack.scrollWidth>stack.clientWidth+1}})
    if(mode==='desktop')assert.ok(reach.all,'diagnostics do not put any card header out of reach');assert.equal(reach.sideways,false,'the card stack does not scroll sideways')
    await page.screenshot({path:`tests/ui/artifacts/follow-on/${mode}-performance.png`})
    await page.evaluate(()=>{fixture.snapshot={...fixture.snapshot,recommendation:{level:2,targetLevel:1,observedFps:20}};fixture.emit()})
    const recommendationCard=page.locator('aside.world-inspector .wi-card[data-section=performance]')
    if(!await recommendationCard.evaluate(el=>el.classList.contains('is-open')))await recommendationCard.locator('.wi-head').click()
    await page.locator('.performance-recommendation').scrollIntoViewIfNeeded()
    const centered = await page.locator('.performance-recommendation').evaluate(el => {
      const r = el.getBoundingClientRect()
      return !el.closest('aside.world-inspector') && Math.abs(r.left + r.width / 2 - innerWidth / 2) <= 1
    })
    assert.ok(centered, 'the offer floats in the centre independently of the open card')
    await page.screenshot({path:`tests/ui/artifacts/follow-on/${mode}-recommendation.png`})
    assert.match(await page.locator('.performance-recommendation').innerText(),/Running slow at Medium \(20 fps\). Switch to Low\?/)
    assert.match(await page.locator('[data-performance=lower]').innerText(),/^Switch to Low$/)
    // Retired vocabulary never reaches the player.
    for(const selector of ['.performance-card','.performance-recommendation'])assert.doesNotMatch(await page.locator(selector).innerText(),/\b(tiers?|safe|mobile|desktop|unmeasured)\b/i,selector)
    // The same notice remains in play, clear of controls and the mode HUD.
    // On a desktop, a click on the world itself captures the cursor and returns to driving: find
    // a point that is the world (the left column and the notice stand over parts of it).
    if(mode==='desktop'){
      const at=await page.evaluate(()=>{for(let y=0.3;y<0.9;y+=0.05)for(let x=0.3;x<0.8;x+=0.05){const e=document.elementFromPoint(innerWidth*x,innerHeight*y);if(e?.tagName==='CANVAS'&&!e.closest('aside.world-inspector'))return[innerWidth*x,innerHeight*y]}return null})
      assert.ok(at,'some of the world shows beside the panels')
      await page.mouse.click(at[0],at[1])
    }
    else {
      // Closing an open card returns to the card list (#2160); Close controls dismisses the rail.
      const cardClose=page.locator('aside.world-inspector .wi-card.is-open > .wi-card-close').first()
      if(await cardClose.isVisible()){await cardClose.tap();await page.locator('aside.world-inspector .panels-close').waitFor({state:'visible'})}
      await page.locator('aside.world-inspector .panels-close').tap()
    }
    await page.locator('aside.world-inspector').waitFor({state:'hidden'})
    assert.ok(await page.locator('.performance-recommendation').isVisible(),'notice remains visible while driving')
    const overlap=await page.locator('.performance-recommendation').evaluate(el=>{
      const r=el.getBoundingClientRect()
      return [...document.querySelectorAll('.match-hud,.race-hud,.gear-selector,.gear-actions,.shell-minimap,.touch-actions,.touch-stick,.inspector-toggle')].filter(other=>{
        const style=getComputedStyle(other),b=other.getBoundingClientRect()
        return style.display!=='none'&&style.visibility!=='hidden'&&b.width>0&&b.height>0&&r.left<b.right&&r.right>b.left&&r.top<b.bottom&&r.bottom>b.top
      }).map(el=>el.className)
    })
    assert.deepEqual(overlap,[],'recommendation has its own space')
    await page.screenshot({path:`tests/ui/artifacts/follow-on/${mode}-recommendation-driving.png`})
    if(mode==='desktop')await page.keyboard.press('Escape')
    else await page.locator('.inspector-toggle').tap()
    await page.locator('aside.world-inspector').waitFor({state:'visible'})
    await page.locator('[data-performance=ignore]').click()
    assert.equal(await page.evaluate(()=>fixture.calls.ignore),1)
    assert.equal(await page.locator('.performance-recommendation').isVisible(),false)
    await page.evaluate(()=>{fixture.snapshot={...fixture.snapshot,recommendation:{level:2,targetLevel:1,observedFps:20}};fixture.emit()})
    await page.locator('[data-performance=lower]').click(); assert.equal(await page.evaluate(()=>fixture.calls.lower),1)
    await page.evaluate(()=>{fixture.snapshot={...fixture.snapshot,recommendation:null};fixture.emit()})
    if(!await page.locator('aside.world-inspector .wi-card[data-section=performance]').evaluate(el=>el.classList.contains('is-open')))await page.locator('aside.world-inspector .wi-card[data-section=performance] .wi-head').click()
    await page.locator('.performance-diagnostics > summary').click()
    await page.waitForFunction(()=>!fixture.snapshot.visible)
    if(mode==='desktop') {
      const search=page.locator('aside.world-inspector .wi-search')
      await page.evaluate(()=>{document.activeElement?.blur();window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW'}))})
      assert.equal(await page.evaluate(()=>mira.game.input.poll().y),1)
      // W outside any field means "drive": it captures the cursor and the panels close. Wait for
      // that to settle either way, free the cursor again, then move focus into a field.
      await page.waitForFunction(()=>document.pointerLockElement===mira.game.canvas,null,{timeout:3000}).catch(()=>{})
      if(await page.evaluate(()=>!!document.pointerLockElement))await page.keyboard.press('Escape')
      await page.locator('aside.world-inspector').waitFor({state:'visible'})
      await search.focus(); await page.keyboard.up('KeyW')
      assert.equal(await page.evaluate(()=>mira.game.input.poll().y),0,'keyup after field focus clears held drive')
      for(const locator of [search,page.locator('aside.world-inspector .wi-head').first(),page.locator('aside.world-inspector .rail-pause')]) {
        await locator.focus()
        const result=await locator.evaluate(el=>{
          const input=mira.game.input, before={...input.poll()}
          el.dispatchEvent(new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true,cancelable:true}))
          const after={...input.poll()};el.dispatchEvent(new KeyboardEvent('keyup',{code:'Space',bubbles:true}));return{before,after}
        })
        assert.deepEqual(result.after,result.before,'native controls cannot toggle special')
      }
      await search.focus();await page.keyboard.press('F3');assert.equal(await page.locator('#frame-time-hud').count(),0,'native input F3 does not open diagnostics')
      await page.mouse.click(650,400)
      await page.waitForFunction(()=>document.pointerLockElement===mira.game.canvas)
      assert.equal(await page.evaluate(()=>mira.game.input.mouseFire),false)
      await page.keyboard.press('Escape')
      await page.waitForFunction(()=>!document.pointerLockElement)
      assert.equal(await page.evaluate(()=>mira.shell.menuOpen),false)
      // Rejected raw and fallback capture must settle without an unhandled rejection.
      await page.evaluate(async()=>{
        const canvas=mira.game.canvas, original=canvas.requestPointerLock
        let calls=0;canvas.requestPointerLock=()=>{calls++;return Promise.reject(new Error('fixture denied'))}
        await mira.shell.captureCursor();canvas.requestPointerLock=original
        if(calls!==2)throw new Error(`Expected raw and fallback, got ${calls}`)
      })
    }
    if(await page.evaluate(()=>!!document.pointerLockElement)){await page.keyboard.press('Escape');await page.waitForFunction(()=>!document.pointerLockElement)}if(await page.locator('.inspector-toggle').isVisible()&&await page.locator('aside.world-inspector').isHidden())await page.locator('.inspector-toggle').click();await page.locator('aside.world-inspector').waitFor({state:'visible'})
    // Leave world: from its button where the top row shows; with one panel open on a phone the
    // row steps aside, so ask as that button does (Shell.askExit).
    if(await page.locator('.exit-world').isVisible())await page.locator('.exit-world').click();else await page.evaluate(()=>mira.shell.askExit())
    await page.locator('.exit-leave').click(); await page.waitForFunction(()=>!mira.shell.playing)
    // Back in the lobby the view eases home before the labels return: wait for them.
    await enterFromLobby()
    await page.waitForFunction(()=>mira.shell.playing&&!mira.shell.dropping,null,{timeout:60000})
    assert.equal(await page.evaluate(()=>fixture.listeners.size),1,'lobby return does not duplicate subscription')
    assert.equal(await page.evaluate(()=>fixture.qualityListeners.size),1,'lobby return does not duplicate the quality subscription')
    await page.evaluate(()=>mira.shell.performancePanel.dispose())
    assert.equal(await page.evaluate(()=>fixture.listeners.size),0,'dispose releases subscription')
    assert.equal(await page.evaluate(()=>fixture.qualityListeners.size),0,'dispose releases the quality subscription')
    assert.equal(await page.locator('.performance-card').count(),0,'dispose removes the Performance card')
    const lifecycle = await page.evaluate(async()=>{
      const {PerformancePanel}=await import('/src/ui/PerformancePanel.ts')
      let maxRenderMs=0
      for(let i=0;i<3;i++){
        const panel=new PerformancePanel(mira.shell.element,()=>{},fixture.quality)
        mira.shell.element.append(panel.element)
        fixture.snapshot={...fixture.snapshot,visible:true}
        const start=performance.now();panel.configure(fixture.source);maxRenderMs=Math.max(maxRenderMs,performance.now()-start)
        panel.dispose()
        if(fixture.listeners.size||fixture.qualityListeners.size)throw new Error('Leaked subscription')
      }
      return{maxRenderMs,remaining:document.querySelectorAll('.performance-card').length}
    })
    assert.equal(lifecycle.remaining,0)
    console.log(`${mode}: fixture initial render max ${lifecycle.maxRenderMs.toFixed(2)}ms (shared host, not device benchmark)`)

    assert.deepEqual(errors,[])
    console.log(`${mode}: normal entry, panel lifecycle and cursor/forms passed`)
  }finally{await browser.close()}
}
