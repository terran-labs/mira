import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { devices, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { serverUrl } from './lib/server.mjs'
import { settledLobby } from './stateWait.mjs'
// Text selection on touch, in WebKit on an iPhone and an iPad. Bugs caught: the room and name
// fields not selectable with the native keyboard; a drag on the galaxy selecting page text; a
// tap on a world not entering it.
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs selection-controls
await mkdir('tests/ui/artifacts/selection-controls', {recursive:true})
for(const device of ['iPhone 14','iPad Pro 11 landscape']) {
 const browser=await webkit.launch()
 try {
  const page=await browser.newPage({...devices[device]});const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(`${serverUrl('selection-controls')}?room=selection-controls-${Date.now()}`)
  await page.locator('.boot-veil').waitFor({state:'hidden',timeout:120000})
  // Pre-entry the lobby runs no world simulation (3a858055b), so game.tick stays 0: wait for the galaxy's own renderer instead (#745).
  await page.waitForFunction(()=>window.mira?.shell?.galaxy?.live,null,{timeout:120000})
  const selectField=async(locator,value)=>{
   await locator.tap();await page.keyboard.press('Meta+A');await page.keyboard.type(value)
   assert.equal(await locator.inputValue(),value)
   await page.keyboard.press('Meta+A')
   assert.equal(await locator.evaluate(e=>e.selectionEnd-e.selectionStart),value.length,'native keyboard selects editable text')
  }
  await page.evaluate(()=>mira.shell.showPanel('explore'))
  await page.locator('#shell-room').waitFor({state:'visible'})
  await selectField(page.locator('#shell-room'),'editable-room')
  await selectField(page.locator('#shell-name'),'Editable Pilot')
  await page.keyboard.press('Escape');await page.evaluate(()=>mira.shell.showPanel('index'))
  await settledLobby(page)
  // Native mouse drag exercises the galaxy pointer path; mobile native taps follow below.
  const canvas=page.locator('canvas.galaxy-canvas');const galaxy=await page.locator('.galaxy').count()
  const box=await page.locator('#game').boundingBox()
  await page.mouse.move(box.width*.5,box.height*.25);await page.mouse.down();await page.mouse.move(box.width*.65,box.height*.3,{steps:12});await page.mouse.up()
  assert.equal(await page.evaluate(()=>getSelection().isCollapsed),true,'galaxy drag selects no text')
  // A finger on the current world itself, where a player taps: the galaxy picks by the planet.
  const world=await page.evaluate(()=>{const id=document.querySelector('.galaxy-label.is-current').dataset.world,p=mira.shell.galaxy.screen.find(s=>s.id===id&&s.visible),r=document.querySelector('.galaxy-canvas').getBoundingClientRect();return p&&{x:r.left+p.x,y:r.top+p.y}})
  assert.ok(world,'the current world is on screen')
  await page.touchscreen.tap(world.x,world.y)
  await page.locator('.planet-card.is-pinned.is-shown .pc-enter').tap()
  await page.waitForFunction(()=>mira.shell.playing&&!mira.shell.dropping,null,{timeout:120000})
  if(await page.locator('aside.world-inspector').isHidden())await page.locator('.inspector-toggle').tap()
  await page.locator('aside.world-inspector').waitFor({state:'visible'})
  await selectField(page.locator('aside.world-inspector .wi-search'),'time of day')
  const row=page.locator('.wi-row[data-id="sun.timeOfDay"]')
  await row.locator('.wi-num').tap()
  await selectField(row.locator('.wi-num-edit'),'12')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(async()=> (await import('/shared/params.ts')).params.get('sun.timeOfDay').value),12)
  await row.locator('input[type=range]').tap()
  assert.ok(await page.evaluate(()=>(visualViewport?.scale??1)<=1.01))
  await page.screenshot({path:`tests/ui/artifacts/selection-controls/${device.replaceAll(' ','-')}-editing.png`})
  await page.locator('aside.world-inspector .wi-search').fill('');await page.locator('aside.world-inspector .wi-search').blur()
  // Closing an open card returns to the card list (#2160); Close controls dismisses the rail.
  const cardClose=page.locator('aside.world-inspector .wi-card.is-open > .wi-card-close').first()
  if(await cardClose.isVisible()){await cardClose.tap();await page.locator('aside.world-inspector .panels-close').waitFor({state:'visible'})}
  await page.locator('aside.world-inspector .panels-close').tap()
  await page.locator('aside.world-inspector').waitFor({state:'hidden'})
  const gear=page.locator('.gear-selector button:visible').first()
  if(await gear.count())await gear.tap()
  const drag=await page.evaluate(()=>{
    const map=document.querySelector('.shell-minimap').getBoundingClientRect(),x=innerWidth*.3,y=map.top>innerHeight*.5?map.top*.6:innerHeight*.6
    const target=document.elementFromPoint(x,y)
    for(const[type,dy]of[['pointerdown',0],['pointermove',-30]])target.dispatchEvent(new PointerEvent(type,{pointerId:71,pointerType:'touch',clientX:x,clientY:y+dy,bubbles:true,cancelable:true}))
    const active=document.querySelector('.touch-stick').classList.contains('is-active'),forward=mira.game.input.external.y
    target.dispatchEvent(new PointerEvent('pointerup',{pointerId:71,pointerType:'touch',clientX:x,clientY:y-30,bubbles:true,cancelable:true}))
    return {active,forward,released:mira.game.input.external.y}
  })
  assert.ok(drag.active&&drag.forward>0);assert.equal(drag.released,0)
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({device,nativeFields:true,slider:true,galaxyDrag:true,simulatedStick:drag,errors}))
 }finally{await browser.close()}
}
