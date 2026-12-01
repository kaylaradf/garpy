package com.garp.tracker

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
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
    private var webViewRef: WebView? = null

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

        handleShareIntent(intent)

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
        handleShareIntent(intent)
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        val extracted = extractGrabUrl(intent.getStringExtra(Intent.EXTRA_TEXT)) ?: return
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
        if (cleaned.isNotEmpty()) {
            webViewRef?.loadUrl(cleaned)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Composable
    private fun GarpWebViewScreen() {
        val activeUrl = serverUrl

        BackHandler(enabled = webViewRef?.canGoBack() == true) {
            webViewRef?.goBack()
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
        ) {
            if (activeUrl.isNotBlank()) {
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
                            }
                            addJavascriptInterface(AndroidBridge(), "AndroidBridge")
                            webChromeClient = WebChromeClient()
                            webViewClient = object : WebViewClient() {
                                override fun shouldOverrideUrlLoading(
                                    view: WebView,
                                    request: WebResourceRequest
                                ): Boolean {
                                    val target = request.url
                                    val serverHost = runCatching { Uri.parse(serverUrl).host }.getOrNull()
                                    // Keep same-origin GARP navigation inside WebView; open Grab/external links natively
                                    if (serverHost != null && target.host.equals(serverHost, ignoreCase = true)) {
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
                                    if (pendingSharedLink != null) {
                                        dispatchSharedLinkToWeb()
                                    }
                                }

                                override fun onReceivedError(
                                    view: WebView,
                                    request: WebResourceRequest,
                                    error: WebResourceError
                                ) {
                                    if (request.isForMainFrame) {
                                        loadError = error.description?.toString() ?: "Tidak dapat terhubung ke server GARP"
                                    }
                                }
                            }
                            webViewRef = this
                            loadUrl(activeUrl)
                        }
                    },
                    update = { wv ->
                        webViewRef = wv
                    }
                )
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
                                    webViewRef?.loadUrl(activeUrl)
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

    inner class AndroidBridge {
        @JavascriptInterface
        fun consumeSharedLink(): String? {
            val link = pendingSharedLink
            pendingSharedLink = null
            return link
        }

        @JavascriptInterface
        fun openSettings() {
            runOnUiThread { showSettings = true }
        }
    }

    companion object {
        const val PREF_SERVER_URL = "garp_server_url"
        const val DEFAULT_SERVER_URL = "http://10.0.2.2:3000"
        private val URL_REGEX = Regex("https?://\\S+")

        fun extractGrabUrl(text: String?): String? =
            text?.let { URL_REGEX.find(it)?.value?.trimEnd(')', '.', ',', '!', '\'', '"') }?.takeIf {
                it.contains("app.grab.com") || it.contains("sharelocation.grab.com")
            }
    }
}
