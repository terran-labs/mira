package cc.mira.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.GameManager
import android.app.GameState
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.PerformanceHintManager
import android.os.Process
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import java.io.File
import java.io.IOException
import android.util.Base64
import android.util.Log
import android.view.FrameMetrics
import android.view.View
import android.view.Window
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.window.OnBackInvokedDispatcher
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors


/** Fullscreen shell for the flavor's Mira site. */
class MainActivity : Activity() {
    private lateinit var web: WebView
    private var power: PowerManager? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var chooserRequest = 0
    /** The page's request for the microphone while Android asks the player about it. */
    private var microphoneRequest: PermissionRequest? = null
    private var dismissPopup: (() -> Unit)? = null
    private var reportPort: WebMessagePort? = null
    private val reportWorker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val reportScript by lazy { resources.openRawResource(R.raw.report_bridge).bufferedReader().use { it.readText() } }
    @Volatile private var requestedRate: Float = 0f
    private var uiFrameHintsEnabled = false
    private var gameStateHintsEnabled = true
    private var lastGameStateLoading: Boolean? = null
    private var lastGameStateMode: Int? = null
    private val thermalHeadroomLock = Any()
    private val thermalHeadroomCache = HashMap<Int, Pair<Float, Long>>()
    private val displayLog = object : Runnable {
        override fun run() {
            Log.i(TAG, "display ${display?.refreshRate} Hz mode ${display?.mode?.modeId} thermal ${power?.currentThermalStatus}")
            if (::web.isInitialized) web.postDelayed(this, 5000)
        }
    }

    private var frameHints: PerformanceHintManager.Session? = null
    private var hintTargetNs = 0L
    private val onFrameMetrics = Window.OnFrameMetricsAvailableListener { _, frame, _ ->
        val session = frameHints ?: return@OnFrameMetricsAvailableListener
        // These four stages run on our UI thread. Chromium renderer, GPU and vsync wait time
        // belong to different work and must not be reported against this thread's target.
        val input = frame.getMetric(FrameMetrics.INPUT_HANDLING_DURATION)
        val animation = frame.getMetric(FrameMetrics.ANIMATION_DURATION)
        val layout = frame.getMetric(FrameMetrics.LAYOUT_MEASURE_DURATION)
        val draw = frame.getMetric(FrameMetrics.DRAW_DURATION)
        val budget = frame.getMetric(FrameMetrics.DEADLINE)
        if (budget > 0 && input >= 0 && animation >= 0 && layout >= 0 && draw >= 0) {
            val work = input + animation + layout + draw
            if (work > 0) {
                if (budget != hintTargetNs) {
                    session.updateTargetWorkDuration(budget)
                    hintTargetNs = budget
                }
                session.reportActualWorkDuration(work)
            }
        }
    }

    private fun applyGameState(isLoading: Boolean, mode: Int) {
        if (Build.VERSION.SDK_INT < 33 || !gameStateHintsEnabled) return
        val clamped = mode.coerceIn(0, 4)
        if (lastGameStateLoading == isLoading && lastGameStateMode == clamped) return
        lastGameStateLoading = isLoading
        lastGameStateMode = clamped
        try {
            getSystemService(GameManager::class.java)?.setGameState(GameState(isLoading, clamped))
            Log.i(TAG, "gameState isLoading=$isLoading mode=$clamped")
        } catch (error: RuntimeException) {
            Log.w(TAG, "setGameState failed", error)
        }
    }

    override fun onResume() {
        super.onResume()
        // Game Dashboard can change modes in an overlay while the page stays visible.
        val mode = MiraNative().gameMode()
        web.evaluateJavascript("window.dispatchEvent(new Event('mira:gamemode'))", null)
        web.removeCallbacks(displayLog)
        web.postDelayed(displayLog, 2000)
        val rate = display?.refreshRate
        if (uiFrameHintsEnabled && rate != null && rate > 0) {
            hintTargetNs = (1_000_000_000.0 / rate).toLong()
            frameHints = getSystemService(PerformanceHintManager::class.java)
                ?.createHintSession(intArrayOf(Process.myTid()), hintTargetNs)
            if (frameHints != null) window.addOnFrameMetricsAvailableListener(onFrameMetrics, main)
        }
        Log.i(TAG, "resumed gameMode=$mode frameHints=${frameHints != null} uiFrameHints=$uiFrameHintsEnabled gameStateHints=$gameStateHintsEnabled")
    }

    override fun onPause() {
        if (::web.isInitialized) web.removeCallbacks(displayLog)
        if (Build.VERSION.SDK_INT >= 33) applyGameState(false, GameState.MODE_NONE)
        frameHints?.let {
            window.removeOnFrameMetricsAvailableListener(onFrameMetrics)
            it.close()
            frameHints = null
        }
        super.onPause()
    }

    private fun cachedThermalHeadroom(seconds: Int): Float {
        val clamped = seconds.coerceIn(0, 60)
        val now = SystemClock.elapsedRealtime()
        synchronized(thermalHeadroomLock) {
            val cached = thermalHeadroomCache[clamped]
            if (cached != null && now - cached.second < THERMAL_HEADROOM_CACHE_MS) {
                return cached.first
            }
        }
        val value = power?.getThermalHeadroom(clamped) ?: Float.NaN
        if (value.isFinite()) {
            synchronized(thermalHeadroomLock) {
                thermalHeadroomCache[clamped] = value to now
            }
        }
        return value
    }

    private fun applyRequestedFrameRate(hz: Float) {
        val clamped = if (hz.isFinite() && hz > 0f) hz.coerceIn(24f, 240f) else 0f
        requestedRate = clamped
        // Modes at the current resolution only: the fastest mode overall can be a smaller one.
        val now = display?.mode
        val modes = display?.supportedModes.orEmpty().filter {
            now == null || (it.physicalWidth == now.physicalWidth && it.physicalHeight == now.physicalHeight)
        }
        val mode = if (clamped > 0f) modes.minByOrNull { kotlin.math.abs(it.refreshRate - clamped) }
            else modes.maxByOrNull { it.refreshRate }
        if (mode != null) {
            window.attributes = window.attributes.apply {
                preferredDisplayModeId = mode.modeId
                preferredRefreshRate = mode.refreshRate
            }
            Log.i(TAG, "asked for mode ${mode.modeId} at ${mode.refreshRate} Hz of ${modes.joinToString { "${it.modeId}:${it.refreshRate}" }}")
        } else if (clamped > 0f) {
            window.attributes = window.attributes.apply { preferredRefreshRate = clamped }
        }
        if (Build.VERSION.SDK_INT >= 35 && ::web.isInitialized) {
            web.setRequestedFrameRate(if (clamped > 0f) clamped else View.REQUESTED_FRAME_RATE_CATEGORY_HIGH)
        }
    }

    /** Read-only telemetry and display frame-rate hint. Android injects this interface into every document frame. */
    inner class MiraNative {
        /** Android's thermal status: 0 none, 1 light, 2 moderate, 3 severe, 4 critical, 5 emergency, 6 shutdown. */
        @JavascriptInterface fun thermalStatus(): Int = power?.currentThermalStatus ?: 0
        /** Forecast headroom in `seconds`: 1.0 is where throttling starts; NaN where the device cannot say. */
        @JavascriptInterface fun thermalHeadroom(seconds: Int): Float = cachedThermalHeadroom(seconds)
        /** Hint SurfaceFlinger to target `hz` (60 when capped, 120 when uncapped). */
        @JavascriptInterface fun setFrameRate(hz: Float) {
            main.post { applyRequestedFrameRate(hz) }
        }
        /** The display's current refresh rate in Hz, to compare with what the page measures. */
        @JavascriptInterface fun displayRefreshRate(): Float = display?.refreshRate ?: 0f
        /** Game Mode the system runs us in: 0 unsupported, 1 standard, 2 performance, 3 battery, 4 custom. */
        @JavascriptInterface fun gameMode(): Int = getSystemService(GameManager::class.java)?.gameMode ?: 0
        /** Report Android 13+ GameState loading and gameplay mode hints to GameManager. */
        @JavascriptInterface fun setGameState(isLoading: Boolean, mode: Int) {
            main.post { applyGameState(isLoading, mode) }
        }
        @JavascriptInterface fun version(): String = "mira-android ${BuildConfig.VERSION_NAME}"
    }

    private fun isMiraUrl(url: Uri): Boolean =
        url.scheme == "https" && url.host in setOf("mira.cc", "beta.mira.cc") &&
            url.port in setOf(-1, 443) && url.userInfo == null

    /**
     * Serves packaged web assets under the flavor's own HTTPS origin when BuildConfig.BUNDLED is
     * enabled (build.sh --bundled). Live builds return null immediately and intercept nothing.
     * Unbundled paths such as /presence or /ws fall through to the live network.
     */
    private fun openBundledAsset(url: Uri): WebResourceResponse? {
        if (!BuildConfig.BUNDLED) return null
        if (url.scheme != "https" || url.host != BuildConfig.HOST ||
            url.port !in setOf(-1, 443) || url.userInfo != null
        ) return null
        val rawPath = url.path.orEmpty()
        val normalized = when {
            rawPath.isEmpty() || rawPath == "/" -> "index.html"
            rawPath.endsWith("/") -> "${rawPath.removePrefix("/")}index.html"
            else -> rawPath.removePrefix("/")
        }
        val segments = normalized.split('/')
        if (segments.any { it.isEmpty() || it == "." || it == ".." || '\\' in it || ':' in it }) return null
        val assetPath = segments.joinToString("/")
        val stream = try {
            assets.open(assetPath)
        } catch (_: IOException) {
            return null
        }
        val ext = assetPath.substringAfterLast('.', "").lowercase()
        val mime = BUNDLED_MIME_TYPES[ext]
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
            ?: "application/octet-stream"
        val encoding = if (mime.startsWith("text/") || mime == "application/javascript" ||
            mime == "application/json" || mime == "image/svg+xml"
        ) "UTF-8" else null
        return WebResourceResponse(mime, encoding, stream)
    }

    /** Only the top document of this exact HTTPS origin receives the privileged port. */
    private fun connectReports(url: Uri) {
        if (!isMiraUrl(url) || reportPort != null) return
        val origin = Uri.parse("https://${url.host}")
        val handshake = UUID.randomUUID().toString()
        val (host, page) = web.createWebMessageChannel()
        reportPort = host
        host.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                val data = message.data ?: return
                if (reportPort !== port) return
                val separator = data.indexOf('\n')
                if (separator < 0) return
                fun args() = runCatching { JSONArray(data.substring(separator + 1)) }.getOrNull()
                fun reply(id: Long, ok: Boolean) {
                    if (reportPort === port) port.postMessage(WebMessage("[$id,$ok]"))
                }
                when (data.substring(0, separator)) {
                    "openExternal" -> {
                        val args = args() ?: return
                        reply(args.optLong(0), openExternalUrl(Uri.parse(args.optString(1))))
                    }
                    "saveImage" -> reportWorker.execute {
                        val args = args() ?: return@execute
                        val saved = decodePng(args.optString(1))?.let { savePngToMedia(it, args.optString(2)) } ?: false
                        main.post { reply(args.optLong(0), saved) }
                    }
                    "copyImage" -> reportWorker.execute {
                        val args = args() ?: return@execute
                        val image = decodePng(args.optString(1))?.let { stageClipboardPng(it) }
                        main.post {
                            val copied = image != null && reportPort === port && copyPng(image)
                            if (!copied) image?.delete()
                            reply(args.optLong(0), copied)
                        }
                    }
                }
            }
        })
        web.evaluateJavascript("$reportScript(${JSONObject.quote(origin.toString())},${JSONObject.quote(handshake)})") { ready ->
            if (ready == "true" && reportPort === host) web.postWebMessage(WebMessage(handshake, arrayOf(page)), origin)
            else {
                page.close()
                if (reportPort === host) disconnectReports()
            }
        }
    }

    private fun disconnectReports() {
        reportPort?.close()
        reportPort = null
    }

    private fun openExternalUrl(url: Uri): Boolean {
        if (url.scheme !in setOf("http", "https") || url.host.isNullOrBlank() || url.userInfo != null) return false
        val browserIntent = Intent(Intent.ACTION_VIEW, url).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            selector = Intent(Intent.ACTION_VIEW, Uri.fromParts("https", "", null)).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
            }
        }
        return try {
            startActivity(browserIntent)
            true
        } catch (_: ActivityNotFoundException) {
            Log.w(TAG, "No browser available for external link")
            false
        } catch (_: SecurityException) {
            false
        }
    }

    private fun decodePng(base64Png: String): ByteArray? {
        val payload = base64Png.substringAfter(',', base64Png).trim()
        if (payload.isEmpty() || payload.length > 36_000_000) return null
        val bytes = try {
            Base64.decode(payload, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return null
        }
        if (bytes.size < PNG_SIGNATURE.size || PNG_SIGNATURE.indices.any { bytes[it] != PNG_SIGNATURE[it] }) return null
        return bytes
    }

    private fun stageClipboardPng(bytes: ByteArray): File? {
        val directory = ShotClipboardProvider.directory(this)
        val image = File(directory, "mira-${UUID.randomUUID()}.png")
        return try {
            directory.mkdirs()
            image.writeBytes(bytes)
            image
        } catch (error: Exception) {
            image.delete()
            Log.w(TAG, "Failed to prepare screenshot clipboard image", error)
            null
        }
    }

    private fun copyPng(image: File): Boolean {
        return try {
            val clipboard = getSystemService(ClipboardManager::class.java) ?: return false
            val uri = ShotClipboardProvider.uri(this, image)
            clipboard.setPrimaryClip(ClipData.newUri(contentResolver, "Mira screenshot", uri))
            reportWorker.execute {
                // Keep recent clipboard history available without growing the cache indefinitely.
                image.parentFile?.listFiles()?.filter { it != image }
                    ?.sortedByDescending { it.lastModified() }?.drop(3)?.forEach { it.delete() }
            }
            true
        } catch (error: Exception) {
            Log.w(TAG, "Failed to copy screenshot", error)
            false
        }
    }

    private fun savePngToMedia(bytes: ByteArray, rawName: String): Boolean {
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
        val safeName = "${baseName.take(180)}.png"
        val volume = MediaStore.VOLUME_EXTERNAL_PRIMARY
        return writePng(bytes, safeName, MediaStore.Images.Media.getContentUri(volume), Environment.DIRECTORY_PICTURES) ||
            writePng(bytes, safeName, MediaStore.Downloads.getContentUri(volume), Environment.DIRECTORY_DOWNLOADS)
    }

    private fun writePng(bytes: ByteArray, name: String, collection: Uri, directory: String): Boolean {
        val resolver = contentResolver
        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
            put(MediaStore.MediaColumns.RELATIVE_PATH, "$directory/Mira")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }
        var row: Uri? = null
        return try {
            row = resolver.insert(collection, values) ?: return false
            val stream = resolver.openOutputStream(row) ?: throw IllegalStateException("No output stream")
            stream.use { it.write(bytes) }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            check(resolver.update(row, values, null, null) == 1)
            true
        } catch (error: Exception) {
            row?.let { runCatching { resolver.delete(it, null, null) } }
            Log.w(TAG, "Failed to save screenshot", error)
            false
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        chooserRequest = savedInstanceState?.getInt("chooserRequest") ?: 0
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        power = getSystemService(PowerManager::class.java)
        val initialRate = intent.getFloatExtra("rate", 0f)
        requestedRate = if (initialRate.isFinite() && initialRate > 0f) initialRate.coerceIn(24f, 240f) else 0f
        uiFrameHintsEnabled = intent.getBooleanExtra("uiFrameHints", false)
        gameStateHintsEnabled = intent.getBooleanExtra("gameStateHints", true)
        // WebView sets its own frame-rate vote (the High category, 90 to 120 Hz) on every draw on
        // Android 15 and later; voting again right after its draw makes the explicit rate stick.
        web = object : WebView(this) {
            override fun onDraw(canvas: android.graphics.Canvas) {
                super.onDraw(canvas)
                if (Build.VERSION.SDK_INT >= 35) {
                    val rate = requestedRate
                    setRequestedFrameRate(if (rate > 0f) rate else 120f)
                }
            }
        }
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.settings.mediaPlaybackRequiresUserGesture = false
        web.settings.setSupportMultipleWindows(true)
        web.webChromeClient = object : WebChromeClient() {
            /**
             * Voice chat (#2025). Only Mira's own sites, and only the microphone: a request that also
             * names the camera, or that comes from any other site, is refused.
             */
            override fun onPermissionRequest(request: PermissionRequest) {
                if (!isMiraUrl(request.origin) || !request.resources.contentEquals(MICROPHONE_ONLY)) {
                    request.deny()
                    return
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(MICROPHONE_ONLY)
                    return
                }
                // Android shows one question at a time: a newer request takes over the answer to it.
                val asking = microphoneRequest != null
                microphoneRequest?.deny()
                microphoneRequest = request
                if (!asking) requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE_QUESTION)
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (microphoneRequest === request) microphoneRequest = null
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                if (!isUserGesture) return false
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                dismissPopup?.invoke()
                val popup = WebView(this@MainActivity)
                var handled = false
                lateinit var cleanup: Runnable
                fun finishPopup() {
                    if (handled) return
                    handled = true
                    dismissPopup = null
                    main.removeCallbacks(cleanup)
                    popup.stopLoading()
                    main.post { popup.destroy() }
                }
                cleanup = Runnable { finishPopup() }
                dismissPopup = { finishPopup() }
                fun routeTarget(target: Uri?): Boolean {
                    val urlText = target?.toString() ?: return false
                    if (urlText == "about:blank") return false
                    if (handled) return true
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
                        !request.isForMainFrame || routeTarget(request.url)

                    override fun onPageStarted(popupView: WebView?, url: String?, favicon: Bitmap?) {
                        val target = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
                        if (target != null) routeTarget(target)
                    }
                }
                main.postDelayed(cleanup, 10_000)
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onShowFileChooser(
                webView: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?
            ): Boolean {
                if (callback == null) return false
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                // A superseded picker's result can arrive after the next one has opened.
                chooserRequest = chooserRequest % 65534 + 1
                val intent = (params?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                }).apply {
                    if (params?.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    val acceptTypes = params?.acceptTypes.orEmpty().flatMap { it.split(',') }.mapNotNull {
                        val type = it.trim().lowercase()
                        when {
                            '/' in type -> type
                            type.startsWith('.') -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(type.drop(1))
                            else -> null
                        }
                    }.distinct()
                    if (acceptTypes.isNotEmpty()) {
                        type = if (acceptTypes.size == 1) acceptTypes[0] else "*/*"
                        if (acceptTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    } else if (type.isNullOrBlank()) {
                        type = "*/*"
                    }
                }
                try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(intent, chooserRequest)
                } catch (_: ActivityNotFoundException) {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = null
                } catch (_: SecurityException) {
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = null
                }
                return true
            }
        }
        web.addJavascriptInterface(MiraNative(), "MiraNative")
        web.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                if (BuildConfig.BUNDLED && request.method.equals("GET", ignoreCase = true)) {
                    openBundledAsset(request.url)
                } else {
                    null
                }
            override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) {
                disconnectReports()
            }
            override fun onPageFinished(view: WebView, url: String) {
                if (view.url == url) connectReports(Uri.parse(url))
            }
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (isMiraUrl(url)) return false
                if (request.isForMainFrame) openExternalUrl(url)
                return true
            }
        }
        setContentView(web)
        if (Build.VERSION.SDK_INT >= 33) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT) {
                navigateBack()
            }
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
        applyRequestedFrameRate(requestedRate)
        // --ez sustained true: the clocks the device can hold indefinitely, instead of bursting and throttling.
        val sustained = intent.getBooleanExtra("sustained", false)
        if (sustained && power?.isSustainedPerformanceModeSupported == true) window.setSustainedPerformanceMode(true)
        Log.i(TAG, "sustained supported=${power?.isSustainedPerformanceModeSupported} requested=$sustained gameMode=${MiraNative().gameMode()}")
        // Thermal status to the page as it changes; the page reads the current one through the bridge.
        thermalListener = PowerManager.OnThermalStatusChangedListener { status ->
            Log.i(TAG, "thermal status $status headroom ${cachedThermalHeadroom(10)}")
            web.evaluateJavascript("window.dispatchEvent(new CustomEvent('mira:thermal', { detail: { status: $status } }))", null)
        }
        thermalListener?.let { power?.addThermalStatusListener(mainExecutor, it) }
        web.loadUrl("https://${BuildConfig.HOST}/")
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.hasExtra("rate")) {
            applyRequestedFrameRate(intent.getFloatExtra("rate", 0f))
        }
        if (intent.hasExtra("uiFrameHints")) {
            uiFrameHintsEnabled = intent.getBooleanExtra("uiFrameHints", false)
        }
        if (intent.hasExtra("gameStateHints")) {
            gameStateHintsEnabled = intent.getBooleanExtra("gameStateHints", true)
        }
    }

    private fun navigateBack() {
        if (web.canGoBack()) web.goBack() else finish()
    }

    // API 31–32 dispatch Back here. Newer devices use the registered predictive Back callback.
    @SuppressLint("GestureBackNavigation")
    @Suppress("OVERRIDE_DEPRECATION")
    override fun onBackPressed() = navigateBack()

    @Suppress("OVERRIDE_DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != chooserRequest) return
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
        callback.onReceiveValue(parsed?.filter { it.scheme == "content" }?.takeIf { it.isNotEmpty() }?.toTypedArray())
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != MICROPHONE_QUESTION) return
        val request = microphoneRequest ?: return
        microphoneRequest = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) request.grant(MICROPHONE_ONLY) else request.deny()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putInt("chooserRequest", chooserRequest)
        super.onSaveInstanceState(outState)
    }

    override fun onDestroy() {
        if (::web.isInitialized) web.removeCallbacks(displayLog)
        dismissPopup?.invoke()
        disconnectReports()
        reportWorker.shutdown()
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        microphoneRequest?.deny()
        microphoneRequest = null
        thermalListener?.let { power?.removeThermalStatusListener(it) }
        super.onDestroy()
    }

    companion object {
        const val TAG = "Mira"
        private const val MICROPHONE_QUESTION = 1
        private val MICROPHONE_ONLY = arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
        private const val THERMAL_HEADROOM_CACHE_MS = 11_000L
        private val PNG_SIGNATURE = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
        private val BUNDLED_MIME_TYPES = mapOf(
            "html" to "text/html",
            "js" to "application/javascript",
            "mjs" to "application/javascript",
            "css" to "text/css",
            "json" to "application/json",
            "wasm" to "application/wasm",
            "svg" to "image/svg+xml",
            "png" to "image/png",
            "webp" to "image/webp",
            "jpg" to "image/jpeg",
            "jpeg" to "image/jpeg",
            "ico" to "image/x-icon",
            "glb" to "model/gltf-binary",
            "ktx2" to "application/octet-stream",
            "woff2" to "font/woff2",
        )
    }
}
