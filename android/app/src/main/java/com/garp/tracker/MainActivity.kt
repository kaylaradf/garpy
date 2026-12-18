package com.garp.tracker

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView

class MainActivity : ComponentActivity() {

    private var serverUrl by mutableStateOf("")
    private var showSettings by mutableStateOf(false)
    private var loadError by mutableStateOf<String?>(null)
    private var pageLoaded by mutableStateOf(false)
    private var canGoBack by mutableStateOf(false)

    // Bumped whenever the WebView instance must be thrown away and rebuilt
    // (renderer crash or settings change). AndroidView is keyed on it.
    private var webViewGeneration by mutableIntStateOf(0)

    private var webViewRef: WebView? = null

    // Host currently displayed in the WebView. The bridge methods refuse to act when
    // the loaded page is not the configured GARP origin (removeJavascriptInterface is a
    // no-op on modern WebView, so the check has to happen inside the bridge too).
    @Volatile
    private var currentPageHost: String? = null

    @Volatile
    private var pendingSharedLink: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        val prefs = getPreferences(Context.MODE_PRIVATE)
        serverUrl = prefs.getString(PREF_SERVER_URL, "") ?: ""
        if (serverUrl.isBlank()) {
            showSettings = true
        }

        // A recreated process is handed the original ACTION_SEND intent again;
        // only a genuinely new share (before rotation/process death) may be consumed.
        if (savedInstanceState == null) {
            handleShareIntent(intent)
        }

        setContent {
            val dark = isSystemInDarkTheme()
            val scheme = if (dark) darkColorScheme() else lightColorScheme()

            MaterialTheme(colorScheme = scheme) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background,
                ) {
                    GarpWebViewScreen()
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val extracted = extractGrabUrl(intent.getStringExtra(Intent.EXTRA_TEXT)) ?: return

        // Guard against the same share being replayed on process death / activity recreate.
        val consumed = getPreferences(Context.MODE_PRIVATE).getString(PREF_LAST_SHARED_LINK, null)
        if (consumed == extracted) return
        getPreferences(Context.MODE_PRIVATE).edit()
            .putString(PREF_LAST_SHARED_LINK, extracted)
            .apply()

        pendingSharedLink = extracted
        dispatchSharedLinkToWeb()
    }

    private fun dispatchSharedLinkToWeb() {
        val wv = webViewRef ?: return
        if (!pageLoaded) return
        runOnUiThread {
            wv.evaluateJavascript(
                "window.dispatchEvent(new Event('garp-shared-link'));",
                null
            )
        }
    }

    private fun saveServerUrl(raw: String) {
        var cleaned = raw.trim().trimEnd('/')
        if (cleaned.isNotEmpty() && !cleaned.startsWith("http://") && !cleaned.startsWith("https://")) {
            cleaned = "https://$cleaned"
        }
        getPreferences(Context.MODE_PRIVATE).edit().putString(PREF_SERVER_URL, cleaned).apply()
        serverUrl = cleaned
        loadError = null
        pageLoaded = false
        canGoBack = false
        if (cleaned.isNotEmpty()) {
            webViewRef?.loadUrl(cleaned)
        }
    }

    private fun serverHost(): String? =
        runCatching { Uri.parse(serverUrl).host }.getOrNull()

    /** Destroys the current WebView safely so a new one can be created. */
    private fun destroyWebView(wv: WebView?) {
        val web = wv ?: return
        runCatching {
            (web.parent as? ViewGroup)?.removeView(web)
            web.stopLoading()
            web.loadUrl("about:blank")
            web.clearHistory()
            web.removeAllViews()
            web.destroy()
        }
        if (webViewRef === web) webViewRef = null
        pageLoaded = false
        canGoBack = false
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Composable
    private fun GarpWebViewScreen() {
        val activeUrl = serverUrl

        // canGoBack is real Compose state now: the old expression read a plain field
        // that never triggered recomposition, so BackHandler stayed disabled/enabled
        // with a stale value and the back gesture could drop the user out of the app.
        BackHandler(enabled = canGoBack) {
            webViewRef?.takeIf { it.canGoBack() }?.goBack() ?: Unit
        }

        // Always tear the WebView down when the composable leaves composition.
        DisposableEffect(Unit) {
            onDispose { destroyWebView(webViewRef) }
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            if (activeUrl.isNotBlank()) {
                key(webViewGeneration) {
                    AndroidView(
                        modifier = Modifier.fillMaxSize(),
                        factory = { ctx ->
                            WebView(ctx).apply {
                                setBackgroundColor(AndroidColor.TRANSPARENT)
                                settings.apply {
                                    javaScriptEnabled = true
                                    domStorageEnabled = true
                                    databaseEnabled = true
                                    cacheMode = WebSettings.LOAD_DEFAULT
                                    mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                                    loadWithOverviewMode = true
                                    useWideViewPort = true
                                    setSupportZoom(false)
                                    builtInZoomControls = false
                                    displayZoomControls = false
                                    mediaPlaybackRequiresUserGesture = false
                                    allowFileAccess = false
                                    allowContentAccess = false
                                    setSupportMultipleWindows(false)
                                }
                                addJavascriptInterface(AndroidBridge(), BRIDGE_NAME)
                                webChromeClient = WebChromeClient()
                                webViewClient = object : WebViewClient() {
                                    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                                        super.onPageStarted(view, url, favicon)
                                        pageLoaded = false
                                        loadError = null
                                        pairSettled = false
                                        // Track the real page origin. Bridge calls are rejected unless
                                        // this matches the configured GARP server host.
                                        currentPageHost = url?.let { runCatching { Uri.parse(it).host }.getOrNull() }
                                    }

                                    override fun shouldOverrideUrlLoading(
                                        view: WebView,
                                        request: WebResourceRequest
                                    ): Boolean {
                                        val target = request.url
                                        val host = serverHost()
                                        // Keep same-origin GARP navigation inside WebView; open Grab/external links natively
                                        if (host != null && target.host.equals(host, ignoreCase = true)) {
                                            return false
                                        }
                                        runCatching {
                                            startActivity(Intent(Intent.ACTION_VIEW, target))
                                        }
                                        return true
                                    }

                                    override fun onPageFinished(view: WebView, url: String?) {
                                        super.onPageFinished(view, url)
                                        pageLoaded = true
                                        canGoBack = view.canGoBack()
                                        if (pendingSharedLink != null) {
                                            dispatchSharedLinkToWeb()
                                        }
                                        watchPageHealth()
                                    }

                                    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
                                        super.doUpdateVisitedHistory(view, url, isReload)
                                        canGoBack = view.canGoBack()
                                    }

                                    override fun onReceivedError(
                                        view: WebView,
                                        request: WebResourceRequest,
                                        error: WebResourceError
                                    ) {
                                        if (request.isForMainFrame) {
                                            loadError = error.description?.toString()
                                                ?: "Tidak dapat terhubung ke server GARP"
                                        }
                                    }

                                    // The multi-process WebView renderer can die (low memory, GPU reset).
                                    // Unhandled, this leaves a permanently blank white surface.
                                    override fun onRenderProcessGone(
                                        view: WebView,
                                        detail: RenderProcessGoneDetail
                                    ): Boolean {
                                        destroyWebView(view)
                                        runOnUiThread {
                                            loadError = "Tampilan web berhenti (proses renderer dimuat ulang)."
                                            webViewGeneration += 1
                                        }
                                        return true
                                    }
                                }
                                webViewRef = this
                                loadUrl(activeUrl)
                            }
                        },
                        update = { wv ->
                            webViewRef = wv
                        },
                    )
                }
            }

            // Friendly native fallback when URL is unset or server is unreachable
            if (activeUrl.isBlank() || loadError != null) {
                Surface(
                    modifier = Modifier.fillMaxSize(),
                    color = MaterialTheme.colorScheme.background
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(28.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(
                            text = if (activeUrl.isBlank()) "Hubungkan ke Server GARP" else "Gagal Terhubung ke Server",
                            style = MaterialTheme.typography.titleLarge,
                            fontWeight = FontWeight.Bold,
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = loadError ?: "Masukkan alamat server GARP kamu (contoh: https://track.domainkamu.com atau http://192.168.1.10:3000).",
                            style = MaterialTheme.typography.bodyMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            textAlign = TextAlign.Center
                        )
                        Spacer(Modifier.height(20.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Button(onClick = { showSettings = true }) {
                                Text("Atur URL Server")
                            }
                            if (activeUrl.isNotBlank()) {
                                OutlinedButton(onClick = {
                                    loadError = null
                                    pageLoaded = false
                                    val wv = webViewRef
                                    if (wv != null) wv.reload() else webViewGeneration += 1
                                }) {
                                    Text("Coba Lagi")
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showSettings) {
            var draft by remember(serverUrl) {
                mutableStateOf(serverUrl.ifBlank { DEFAULT_SERVER_URL })
            }
            AlertDialog(
                onDismissRequest = { if (serverUrl.isNotBlank()) showSettings = false },
                title = { Text("Alamat Server GARP") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text(
                            "Aplikasi ini membungkus tampilan web GARP (termasuk peta MapLibre live). Masukkan URL server kamu:",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        OutlinedTextField(
                            value = draft,
                            onValueChange = { draft = it },
                            label = { Text("Server URL") },
                            placeholder = { Text("https://track.domainkamu.com") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                },
                confirmButton = {
                    Button(
                        enabled = draft.isNotBlank(),
                        onClick = {
                            saveServerUrl(draft)
                            showSettings = false
                        }
                    ) {
                        Text("Simpan & Buka")
                    }
                },
                dismissButton = {
                    if (serverUrl.isNotBlank()) {
                        TextButton(onClick = { showSettings = false }) { Text("Batal") }
                    }
                }
            )
        }
    }

    @Volatile
    private var pairSettled = false

    /**
     * Native-side page health check. `app.js` calls pageReady() once it has booted.
     * If it never arrives the WebView rendered nothing usable (bad deploy, missing
     * asset, broken JS) and the native retry card is shown instead of white screen.
     */
    private fun watchPageHealth() {
        pairSettled = false
        window.decorView.postDelayed({
            if (pairSettled) return@postDelayed
            if (isFinishing || isDestroyed) return@postDelayed
            if (loadError == null) {
                loadError = "Halaman GARP tidak selesai dimuat. Server membalas, " +
                    "tetapi tampilan web gagal dijalankan. Periksa versi WebView / System WebView di Play Store."
            }
        }, PAGE_HEALTH_TIMEOUT_MS)
    }

    inner class AndroidBridge {
        private fun isTrustedPage(): Boolean {
            val host = serverHost() ?: return false
            val page = currentPageHost ?: return false
            return page.equals(host, ignoreCase = true)
        }

        @JavascriptInterface
        fun pageReady() {
            if (!isTrustedPage()) return
            pairSettled = true
            runOnUiThread { loadError = null }
        }

        @JavascriptInterface
        fun consumeSharedLink(): String? {
            if (!isTrustedPage()) return null
            val link = pendingSharedLink
            pendingSharedLink = null
            return link
        }

        @JavascriptInterface
        fun openSettings() {
            if (!isTrustedPage()) return
            runOnUiThread { showSettings = true }
        }
    }

    companion object {
        const val PREF_SERVER_URL = "garp_server_url"
        const val PREF_LAST_SHARED_LINK = "garp_last_shared_link"
        const val DEFAULT_SERVER_URL = "http://10.0.2.2:3000"
        const val BRIDGE_NAME = "AndroidBridge"
        private const val PAGE_HEALTH_TIMEOUT_MS = 6000L

        // Grab share text often has trailing prose. Capture only the URL itself:
        // no whitespace/newline, and stop before closing punctuation.
        private val URL_REGEX = Regex("""https?://[^\s<>"']+""")
        private const val TRAILING_JUNK = ").,!'\"”’]"

        fun extractGrabUrl(text: String?): String? =
            text?.let { URL_REGEX.find(it)?.value?.trimEnd(*TRAILING_JUNK.toCharArray()) }
                ?.takeIf {
                    it.contains("app.grab.com") || it.contains("sharelocation.grab.com")
                }
    }
}
