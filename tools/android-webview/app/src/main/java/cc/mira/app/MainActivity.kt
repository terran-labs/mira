package cc.mira.app

import android.app.Activity
import android.app.GameManager
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.util.Log
import android.window.OnBackInvokedDispatcher
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.content.Intent
import android.content.ActivityNotFoundException
import android.webkit.WebView
import android.webkit.WebViewClient


/** Fullscreen shell for the flavor's Mira site. */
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


    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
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
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "https" && url.host in setOf("mira.cc", "beta.mira.cc") &&
                    url.port in setOf(-1, 443) && url.userInfo == null) return false
                if (request.isForMainFrame && url.scheme in setOf("http", "https")) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, url))
                    } catch (_: ActivityNotFoundException) {
                        Log.w(TAG, "No browser available for external link")
                    }
                }
                return true
            }
        }
        setContentView(web)
        onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
            if (web.canGoBack()) web.goBack() else finish()
        }
        web.setOnApplyWindowInsetsListener { view, insets ->
            val cutout = insets.getInsets(WindowInsets.Type.displayCutout())
            view.setPadding(cutout.left, cutout.top, cutout.right, cutout.bottom)
            insets
        }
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
        web.loadUrl("https://${BuildConfig.HOST}/")
    }

    override fun onDestroy() {
        thermalListener?.let { power?.removeThermalStatusListener(it) }
        super.onDestroy()
    }

    companion object {
        const val TAG = "Mira"
    }
}
