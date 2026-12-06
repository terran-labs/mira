package cc.mira.app

import android.app.Activity
import android.app.GameManager
import android.content.ActivityNotFoundException
import android.content.ContentValues
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Message
import android.os.PowerManager
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher


/** Fullscreen shell for the flavor's Mira site. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var power: PowerManager? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null

    /** What the page may ask the host. Write methods run on caller-specified threads without blocking the UI thread. */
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
        /** Open an http/https link in the system browser instead of inside the game WebView. */
        @JavascriptInterface fun openExternal(url: String): Boolean {
            val parsed = runCatching { Uri.parse(url) }.getOrNull() ?: return false
            if (parsed.scheme !in setOf("http", "https") || parsed.host.isNullOrBlank()) return false
            runOnUiThread {
                if (!isFinishing && !isDestroyed) openExternalUrl(parsed)
            }
            return true
        }
        /** Save a base64-encoded PNG screenshot into Pictures/Mira via MediaStore. */
        @JavascriptInterface fun saveImage(base64Png: String, fileName: String): Boolean =
            savePngToPictures(base64Png, fileName)
    }

    private fun isMiraUrl(url: Uri): Boolean =
        url.scheme == "https" && url.host in setOf("mira.cc", "beta.mira.cc") &&
            url.port in setOf(-1, 443) && url.userInfo == null

    private fun openExternalUrl(url: Uri): Boolean {
        if (url.scheme !in setOf("http", "https")) return false
        val browserIntent = Intent(Intent.ACTION_VIEW, url).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("https", "", null)).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
            }
        }
        try {
            startActivity(browserIntent)
            return true
        } catch (_: ActivityNotFoundException) {
            // Fall through to generic ACTION_VIEW when no app matches the HTTPS browser selector.
        } catch (_: SecurityException) {
            // Fall through if the device restricts selector matching.
        }
        val fallbackIntent = Intent(Intent.ACTION_VIEW, url).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            startActivity(fallbackIntent)
            true
        } catch (_: ActivityNotFoundException) {
            Log.w(TAG, "No browser available for external link")
            false
        }
    }

    private fun savePngToPictures(base64Png: String, rawName: String): Boolean {
        val payload = base64Png.substringAfter(',', base64Png).trim()
        if (payload.isEmpty() || payload.length > 36_000_000) return false
        val bytes = try {
            Base64.decode(payload, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return false
        }
        if (bytes.isEmpty()) return false
        val cleaned = rawName.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[^A-Za-z0-9._-]"), "-")
            .trim('-', '.')
        val baseName = if (cleaned.isEmpty()) {
            "mira-screenshot"
        } else if (cleaned.endsWith(".png", ignoreCase = true)) {
            cleaned.dropLast(4).ifEmpty { "mira-screenshot" }
        } else {
            cleaned
        }
        val safeName = "$baseName.png"
        val resolver = contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
            put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/Mira")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        var row: Uri? = null
        return try {
            row = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return false
            val stream = resolver.openOutputStream(row) ?: throw IllegalStateException("No output stream")
            stream.use { it.write(bytes) }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(row, values, null, null)
            true
        } catch (error: Exception) {
            row?.let { runCatching { resolver.delete(it, null, null) } }
            Log.w(TAG, "Failed to save screenshot", error)
            false
        }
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
        web.settings.javaScriptCanOpenWindowsAutomatically = true
        web.settings.setSupportMultipleWindows(true)
        web.webChromeClient = object : WebChromeClient() {
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val popup = WebView(this@MainActivity)
                var handled = false
                lateinit var cleanup: Runnable
                val finishPopup = {
                    popup.removeCallbacks(cleanup)
                    popup.stopLoading()
                    popup.post { popup.destroy() }
                }
                cleanup = Runnable {
                    if (!handled) {
                        handled = true
                        finishPopup()
                    }
                }
                fun routeTarget(target: Uri?): Boolean {
                    val urlText = target?.toString() ?: return false
                    if (urlText == "about:blank") return false
                    if (handled) return true
                    handled = true
                    if (isMiraUrl(target)) {
                        web.post { web.loadUrl(urlText) }
                    } else {
                        openExternalUrl(target)
                    }
                    finishPopup()
                    return true
                }
                popup.webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(popupView: WebView, request: WebResourceRequest): Boolean =
                        routeTarget(request.url)

                    override fun onPageStarted(popupView: WebView?, url: String?, favicon: Bitmap?) {
                        val target = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
                        if (target != null) routeTarget(target)
                    }
                }
                popup.postDelayed(cleanup, 10_000)
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback ?: return false
                val intent = (params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }).apply {
                    if (params?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    val acceptTypes = params?.acceptTypes.orEmpty().map { it.trim() }.filter { it.contains('/') }.distinct()
                    if (acceptTypes.isNotEmpty()) {
                        if (type.isNullOrBlank()) type = if (acceptTypes.size == 1) acceptTypes[0] else "*/*"
                        if (acceptTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    } else if (type.isNullOrBlank()) {
                        type = "*/*"
                    }
                }
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST)
                    true
                } catch (_: ActivityNotFoundException) {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = null
                    false
                }
            }
        }
        web.addJavascriptInterface(MiraNative(), "MiraNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (isMiraUrl(url)) return false
                if (request.isForMainFrame) openExternalUrl(url)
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

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != FILE_CHOOSER_REQUEST) return
        val callback = filePathCallback ?: return
        filePathCallback = null
        if (resultCode != RESULT_OK || data == null) {
            callback.onReceiveValue(null)
            return
        }
        val uris = buildList<Uri> {
            data.data?.let(::add)
            data.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i).uri?.let(::add)
                }
            }
        }.distinct()
        val parsed = if (uris.isNotEmpty()) {
            uris.toTypedArray()
        } else {
            WebChromeClient.FileChooserParams.parseResult(resultCode, data)
        }
        callback.onReceiveValue(parsed)
    }

    override fun onDestroy() {
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        thermalListener?.let { power?.removeThermalStatusListener(it) }
        super.onDestroy()
    }

    companion object {
        const val TAG = "Mira"
        private const val FILE_CHOOSER_REQUEST = 1001
    }
}
