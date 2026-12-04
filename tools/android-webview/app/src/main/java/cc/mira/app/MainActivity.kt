package cc.mira.app

import android.app.Activity
import android.app.GameManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.WebViewAssetLoader

/**
 * Mira as an Android app: the site in a full-screen WebView whose window asks the display for
 * its fastest mode. Two flavours (build.gradle.kts): "Mira Beta" opens https://beta.mira.cc/ and
 * "Mira" opens https://mira.cc/, so the app always runs what the site serves. A bundled build
 * (BuildConfig.BUNDLED, build.sh --bundled) carries the web build inside the package instead,
 * served as the site's own origin, for benchmarks of one exact build and for offline use.
 *
 * Why a shell at all. Chrome on Android holds pages to 60 Hz (ThrottleMainFrameTo60Hz); a
 * WebView does not, and an explicit 120 Hz vote moves the panel from the High category (90 or
 * more) to 120. On a Galaxy Z Fold8 the same frame also costs about 60 per cent of the GPU time
 * it costs in Chrome, measured with tools/device-bench.mjs. Same code, WebGPU and audio worklets
 * working.
 *
 * What the shell adds that the web cannot have:
 *  - `MiraNative`, a small bridge the page reads (src/core/thermal.ts): the device's thermal
 *    status and headroom forecast, so the quality governor can hold or step down before the
 *    clocks collapse, and a `mira:thermal` event whenever the status changes.
 *  - A game declaration (manifest appCategory, game_mode_config), so Game Mode and Samsung's
 *    Game Booster let the player choose a performance or battery profile.
 *  - When bundled, the build on an https origin (WebViewAssetLoader), so storage, workers and
 *    worklets behave as on the web; the room server is named at build time (VITE_SERVER_URL).
 *
 * Intent extras, for benchmarks and experiments: url (a page to load instead of the site or the
 * bundled build; a reversed local port works), rate (requested Hz, default the display's maximum),
 * sustained (sustained performance mode where the device supports it). Back goes back in the
 * page's history, then leaves.
 */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var power: PowerManager? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null

    /** What the page may ask the host. Every method runs on a WebView thread, so it only reads. */
    inner class MiraNative {
        /** Android's thermal status: 0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown. */
        @JavascriptInterface fun thermalStatus(): Int = power?.currentThermalStatus ?: 0
        /** Forecast headroom in `seconds`: 1.0 is where throttling starts; NaN where the device cannot say. */
        @JavascriptInterface fun thermalHeadroom(seconds: Int): Float = power?.getThermalHeadroom(seconds.coerceIn(0, 60)) ?: Float.NaN
        /** The display's current refresh rate in Hz, to compare with what the page measures. */
        @JavascriptInterface fun displayRefreshRate(): Float = display?.refreshRate ?: 0f
        /** Game Mode the system runs us in: 0 unsupported, 1 standard, 2 performance, 3 battery, 4 custom. */
        @JavascriptInterface fun gameMode(): Int = getSystemService(GameManager::class.java)?.gameMode ?: 0
        @JavascriptInterface fun version(): String = "mira-android ${BuildConfig.VERSION_NAME}"
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && web.canGoBack()) { web.goBack(); return true }
        return super.onKeyDown(keyCode, event)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Concept build: chrome://inspect and tools/device-bench.mjs reach the page. Off before a store release.
        WebView.setWebContentsDebuggingEnabled(true)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        power = getSystemService(PowerManager::class.java)
        val wanted = intent.getFloatExtra("rate", 0f)
        // WebView sets its own frame-rate vote (the High category, 90 to 120 Hz) on every draw on
        // Android 15 and later; voting again right after its draw makes the explicit rate stick.
        web = object : WebView(this) {
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                if (Build.VERSION.SDK_INT >= 35) setRequestedFrameRate(if (wanted > 0) wanted else 120f)
            }
        }
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.webChromeClient = WebChromeClient()
        web.addJavascriptInterface(MiraNative(), "MiraNative")
        // A bundled build is served as https://<HOST>/ (index.html and its /assets/) so the page has
        // the site's own origin: the room socket is same-origin (wss://HOST/ws reaches the real
        // server, since sockets are not intercepted), and the server's origin check passes without
        // an allow-list entry for a package origin. A live build intercepts nothing: every request
        // goes to the site, and the WebView keeps the site's storage as a browser would.
        val loader = if (BuildConfig.BUNDLED) WebViewAssetLoader.Builder().setDomain(BuildConfig.HOST).addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(this)).build() else null
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                val response = loader?.shouldInterceptRequest(request.url) ?: return null
                // The asset handler guesses types from the extension and does not know wasm.
                if (request.url.path?.endsWith(".wasm") == true) response.mimeType = "application/wasm"
                return response
            }
        }
        setContentView(web)
        window.insetsController?.let {
            it.hide(WindowInsets.Type.systemBars())
            it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        // Modes at the current resolution only: the fastest mode overall can be a smaller one.
        val now = display?.mode
        val modes = display?.supportedModes.orEmpty().filter { now == null || (it.physicalWidth == now.physicalWidth && it.physicalHeight == now.physicalHeight) }
        val mode = if (wanted > 0) modes.minByOrNull { kotlin.math.abs(it.refreshRate - wanted) } else modes.maxByOrNull { it.refreshRate }
        if (mode != null) {
            window.attributes = window.attributes.apply { preferredDisplayModeId = mode.modeId; preferredRefreshRate = mode.refreshRate }
            Log.i(TAG, "asked for mode ${mode.modeId} at ${mode.refreshRate} Hz of ${modes.joinToString { "${it.modeId}:${it.refreshRate}" }}")
        }
        if (Build.VERSION.SDK_INT >= 35) web.setRequestedFrameRate(if (wanted > 0) wanted else View.REQUESTED_FRAME_RATE_CATEGORY_HIGH)
        // --ez sustained true: the clocks the device can hold indefinitely, instead of bursting and throttling.
        val sustained = intent.getBooleanExtra("sustained", false)
        if (sustained && power?.isSustainedPerformanceModeSupported == true) window.setSustainedPerformanceMode(true)
        Log.i(TAG, "sustained supported=${power?.isSustainedPerformanceModeSupported} requested=$sustained gameMode=${MiraNative().gameMode()}")
        // Thermal status to the page as it changes; the page reads the current one through the bridge.
        thermalListener = PowerManager.OnThermalStatusChangedListener { status ->
            Log.i(TAG, "thermal status $status headroom ${power?.getThermalHeadroom(10)}")
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('mira:thermal', { detail: { status: $status } }))", null)
        }
        thermalListener?.let { power?.addThermalStatusListener(mainExecutor, it) }
        // The display's actual rate every five seconds, to compare with what the page measures.
        val log = object : Runnable { override fun run() { Log.i(TAG, "display ${display?.refreshRate} Hz mode ${display?.mode?.modeId} thermal ${power?.currentThermalStatus}"); web.postDelayed(this, 5000) } }
        web.postDelayed(log, 2000)
        web.loadUrl(intent.getStringExtra("url") ?: if (BuildConfig.BUNDLED) BUNDLED else SITE)
    }

    override fun onDestroy() {
        thermalListener?.let { power?.removeThermalStatusListener(it) }
        super.onDestroy()
    }

    companion object {
        const val TAG = "Mira"
        const val SITE = "https://${BuildConfig.HOST}/"
        const val BUNDLED = "https://${BuildConfig.HOST}/index.html"
    }
}
