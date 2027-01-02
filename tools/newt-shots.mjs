import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const {NEXUS_URL:base,NEXUS_OUT:out} = process.env
assert(base && out,'Run through the Nexus capture queue')
const browser = await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist']})
const errors = []
const views = {
  side:[0,.17,1,-.075,.077,0,16.5],
  above:[0,1,.001,-.075,.057,0,16.5],
  front:[1,.32,.77,.018,.076,0,13.5],
  feet:[0,1,.6,.167,.019,.09,5.5],
  hind:[0,1,.6,-.128,.019,.1,5.5],
  gills:[.2,1,.6,.154,.1,.044,5.5],
  fin:[0,.11,1,-.275,.058,0,6.4],
}
try {
  const page = await browser.newPage()
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{ if (m.type()==='error' || /GPUValidationError/.test(m.text())) errors.push(m.text()) })
  await page.route('**/newt-stand.html',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}))
  await page.goto(new URL('/newt-stand.html',base).href)
  const info = await page.evaluate(async()=> (await import('/tools/newt-stand.js')).stand(false))
  console.log(info)
  assert.equal(info.quality,'Cinematic')
  assert(info.triangles<=7000)
  for (const [name,view] of Object.entries(views)) {
    const uri = await page.evaluate(view=>window.shot(view),view)
    await writeFile(out+'/'+name+'.png',Buffer.from(uri.split(',')[1],'base64'))
  }
  assert.deepEqual(errors,[])
} finally {
  await browser.close()
}
