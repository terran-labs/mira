/**
 * A phone page for a capture tool, and proof that the game treats it as one (#1032, #1135).
 *
 * The game goes by the browser's own name (src/core/device.ts), never by the window's size. A narrow
 * page with touch and a desktop name runs the desktop quality levels and shaders, and its picture says
 * "phone" all the same. It is still Chrome on this machine: this proves which version of the game ran,
 * not how fast a phone runs it.
 */

/**
 * What to hand to newPage or newContext. A tool that wants another size or pixel ratio spreads this
 * first and names its own after it. Only the Android and Mobile words of the name are read, so its
 * Chrome version need not match the installed one.
 */
export const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
}

/**
 * Print the quality profile the game chose by itself, and stop unless it fits the page. Either way
 * round is wrong: a desktop picture of the phone profile is as mislabelled as the reverse. Call it once
 * the game exists and before any setting is applied, since a setting can choose the profile too.
 */
export async function checkProfile(page, phone, label) {
  // A built page has no module to ask, so read the one the quality governor runs.
  const mobile = await page.evaluate(() => window.mira?.game?.quality?.governor?.mobile)
  const size = phone ? 'phone' : 'desktop'
  console.log(`${label}: profile ${typeof mobile !== 'boolean' ? 'unknown' : mobile ? 'mobile' : 'desktop'} on a ${size} page`)
  if (typeof mobile !== 'boolean') throw new Error(`${label}: cannot read the profile. Either the game is not up yet or governor.mobile is gone (src/core/quality.ts)`)
  if (mobile !== phone) throw new Error(`${label}: the game runs its ${mobile ? 'mobile' : 'desktop'} profile on a ${size} page, so this take would be mislabelled`)
}
