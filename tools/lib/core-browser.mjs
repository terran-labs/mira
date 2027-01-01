// MIRA_CHECK_WEBKIT=1 restores the original WebKit cases. Chrome-only cases stay on Chrome.
export function coreBrowserName(env = process.env) {
  return env.MIRA_CHECK_WEBKIT === '1' ? 'webkit' : 'chrome'
}

// Match the ordinary Nexus capture even when a solo job leaves Chrome's flags alone.
export function coreChromeOptions(extraArgs = []) {
  return { channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', ...extraArgs] }
}

export async function launchCoreBrowser() {
  const { chromium, webkit } = await import('playwright-core')
  return coreBrowserName() === 'webkit' ? webkit.launch() : chromium.launch(coreChromeOptions())
}
