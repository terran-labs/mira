import sharp from 'sharp'
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const {NEXUS_URL:base,NEXUS_OUT:out} = process.env
const palette = process.argv.includes('--palette')
const angles = ['front','side','rear','above','face','skin']
assert(base && out,'Run through the Nexus capture queue')
const browser = await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist']})
const errors = []
const views = {
  side:[0,.17,1,-.075,.077,0,16.5],
  above:[0,1,.001,-.075,.057,0,16.5],
  front:[1,.32,.77,.018,.076,0,13.5],
  rear:[-1,.36,.9,-.15,.065,0,14.2],
  face:[.72,.27,1,.217,.083,.025,5.4],
  skin:[.06,.42,1,.061,.073,.022,4.2],
  compare:[0,.21,1,-.075,.078,0,32.5],
  feet:[0,1,.6,.167,.019,.09,5.5],
  hind:[0,1,.6,-.128,.019,.1,5.5],
  gills:[.2,1,.6,.154,.1,.044,5.5],
  fin:[0,.11,1,-.275,.058,0,6.4],
}
async function sheet(prefix,names,file) {
  const width = 1100, gutter = 8
  const cells = []
  for (const [i,name] of names.entries()) {
    const input = await sharp(out+'/'+prefix+'-'+name+'.png').resize(width).png().toBuffer()
    cells.push({input,left:(i%2)*(width+gutter),top:Math.floor(i/2)*(width/2+gutter)})
  }
  const rows = Math.ceil(names.length/2)
  await sharp({create:{width:width*2+gutter,height:rows*(width/2+gutter)-gutter,channels:3,background:'#112127'}})
    .composite(cells).png().toFile(out+'/'+prefix+'-'+file+'.png')
}
try {
  for (const phone of [false,true]) {
    const page = await browser.newPage({isMobile:phone,hasTouch:phone,
      viewport:phone ? {width:844,height:390} : {width:1800,height:900}})
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',m=>{ if (m.type()==='error' || /GPUValidationError/.test(m.text())) errors.push(m.text()) })
    await page.route('**/newt-stand.html',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}))
    await page.goto(new URL('/newt-stand.html',base).href)
    const info = await page.evaluate(async phone=> (await import('/tools/newt-stand.js')).stand(phone),phone)
    console.log(JSON.stringify(info))
    assert.equal(info.quality,phone?'Medium':'Cinematic')
    assert.equal(info.mobile,phone)
    for (const coat of ['lake','cave']) {
      const prefix = coat+'-'+info.quality
      info.counts[coat].forEach(([,n],level)=>assert(n<=[phone?5000:7000,1800,350][level]))
      const selection = coat==='lake' ? angles : phone ? [] : ['face','rear']
      for (const [action,view] of Object.entries(views)) {
        if (palette && action!=='compare' && !selection.includes(action)) continue
        const uri = await page.evaluate(args=>window.shot(args),{coat,action,view})
        await writeFile(out+'/'+prefix+'-'+action+'.png',Buffer.from(uri.split(',')[1],'base64'))
      }
      if (!palette && !phone) {
        const frames = []
        for (let frame=0;frame<8;frame++) {
          const uri = await page.evaluate(args=>window.shot(args),{coat,view:views.side,frame})
          frames.push('step'+frame)
          await writeFile(out+'/'+prefix+'-step'+frame+'.png',Buffer.from(uri.split(',')[1],'base64'))
        }
        await sheet(prefix,frames,'walk')
      }
      if (!palette || coat==='lake') await sheet(prefix,angles,'sheet')
      if (!palette) await sheet(prefix,['feet','hind','gills','fin'],'detail')
    }
    await page.close()
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
