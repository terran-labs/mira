// MIRA_CHECK_WEBKIT=1 restores the original WebKit cases. Chrome-only cases stay on Chrome.
export function coreBrowserName(env = process.env) {
  return env.MIRA_CHECK_WEBKIT === '1' ? 'webkit' : 'chrome'
}

export async function launchCoreBrowser() {
  const { chromium, webkit } = await import('playwright-core')
  return coreBrowserName() === 'webkit' ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true })
}
