package dev.karakord.panel.web

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.view.ViewGroup
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL

private data class PendingDownload(
    val url: String,
    val fileName: String,
    val mimeType: String?,
    val cookie: String?,
    val userAgent: String?,
)

/**
 * WebView endurecido: solo puede mostrar el panel en el puerto local del
 * túnel. El resto de URLs se abre fuera o se bloquea. Sin interfaces JS,
 * sin acceso a archivos, sin contenido mixto y con geolocalización denegada.
 */
@Suppress("DEPRECATION")
@Composable
fun PanelWebView(
    localPort: Int,
    panelUser: String?,
    panelPassword: String?,
    onWebViewCreated: (WebView) -> Unit,
    onProgress: (Int) -> Unit,
    onPageFinished: () -> Unit,
    refreshing: Boolean,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var webView by remember { mutableStateOf<WebView?>(null) }
    var pendingDownload by remember { mutableStateOf<PendingDownload?>(null) }
    var pendingFileCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

    val downloadLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val download = pendingDownload
        pendingDownload = null
        if (result.resultCode == Activity.RESULT_OK && download != null) {
            val destination = result.data?.data
            if (destination != null) {
                scope.launch {
                    val saved = downloadToUri(context, download, destination)
                    android.widget.Toast.makeText(
                        context,
                        if (saved) "Descarga guardada" else "No se pudo guardar la descarga",
                        android.widget.Toast.LENGTH_LONG,
                    ).show()
                }
            }
        }
    }

    val fileLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        val uris = if (result.resultCode == Activity.RESULT_OK) {
            val clip = result.data?.clipData
            if (clip != null && clip.itemCount > 0) {
                Array(clip.itemCount) { index -> clip.getItemAt(index).uri }
            } else {
                result.data?.data?.let { arrayOf(it) }
            }
        } else {
            null
        }
        callback?.onReceiveValue(uris)
    }

    AndroidView(
        modifier = modifier,
        factory = { viewContext ->
            val view = WebView(viewContext).apply {
                setBackgroundColor(android.graphics.Color.TRANSPARENT)
                WebView.setWebContentsDebuggingEnabled(false)
                isVerticalScrollBarEnabled = false

                val cookieManager = CookieManager.getInstance()
                cookieManager.setAcceptCookie(true)
                cookieManager.setAcceptThirdPartyCookies(this, false)

                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = false
                    allowFileAccess = false
                    allowContentAccess = false
                    allowFileAccessFromFileURLs = false
                    allowUniversalAccessFromFileURLs = false
                    setSupportMultipleWindows(false)
                    javaScriptCanOpenWindowsAutomatically = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    mediaPlaybackRequiresUserGesture = true
                    setGeolocationEnabled(false)
                    userAgentString = "$userAgentString KaraKordPanel/0.1"
                }

                webChromeClient = object : WebChromeClient() {
                    override fun onProgressChanged(view: WebView?, newProgress: Int) {
                        onProgress(newProgress)
                    }

                    override fun onGeolocationPermissionsShowPrompt(
                        origin: String?,
                        callback: android.webkit.GeolocationPermissions.Callback,
                    ) {
                        callback.invoke(origin, false, false)
                    }

                    override fun onShowFileChooser(
                        webView: WebView?,
                        filePathCallback: ValueCallback<Array<Uri>>?,
                        fileChooserParams: WebChromeClient.FileChooserParams?,
                    ): Boolean {
                        pendingFileCallback?.onReceiveValue(null)
                        pendingFileCallback = filePathCallback
                        val intent = try {
                            fileChooserParams?.createIntent()
                        } catch (_: Exception) {
                            null
                        }
                        if (intent == null) {
                            pendingFileCallback = null
                            filePathCallback?.onReceiveValue(null)
                            return false
                        }
                        return try {
                            fileLauncher.launch(intent)
                            true
                        } catch (_: Exception) {
                            pendingFileCallback = null
                            filePathCallback?.onReceiveValue(null)
                            false
                        }
                    }
                }

                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(
                        view: WebView,
                        request: WebResourceRequest,
                    ): Boolean = handleNavigation(viewContext, request.url.toString(), localPort)

                    @Suppress("DEPRECATION")
                    override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean =
                        handleNavigation(viewContext, url, localPort)

                    override fun onPageFinished(view: WebView, url: String) {
                        onProgress(100)
                        onPageFinished()
                        if (isAllowedPanelUrl(url, localPort) &&
                            !panelUser.isNullOrEmpty() &&
                            !panelPassword.isNullOrEmpty()
                        ) {
                            view.evaluateJavascript(
                                buildAutofillScript(
                                    username = panelUser,
                                    password = panelPassword,
                                    hasOtpField = true,
                                ),
                                null,
                            )
                        }
                    }
                }

                setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
                    if (!isAllowedPanelUrl(url, localPort)) {
                        openExternally(viewContext, url)
                        return@setDownloadListener
                    }
                    val download = PendingDownload(
                        url = url,
                        fileName = downloadFileName(contentDisposition, url, mimeType),
                        mimeType = mimeType,
                        cookie = CookieManager.getInstance().getCookie(url),
                        userAgent = userAgent,
                    )
                    pendingDownload = download
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = mimeType?.takeIf { it.isNotBlank() } ?: "application/octet-stream"
                        putExtra(Intent.EXTRA_TITLE, download.fileName)
                    }
                    try {
                        downloadLauncher.launch(intent)
                    } catch (_: Exception) {
                        pendingDownload = null
                        android.widget.Toast.makeText(
                            viewContext,
                            "No hay una app para guardar el archivo",
                            android.widget.Toast.LENGTH_LONG,
                        ).show()
                    }
                }

                loadUrl(localPanelUrl(localPort))
            }
            webView = view
            onWebViewCreated(view)
            SwipeRefreshLayout(viewContext).apply {
                addView(
                    view,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                )
                setOnRefreshListener { onRefresh() }
                isRefreshing = refreshing
            }
        },
        update = { layout -> layout.isRefreshing = refreshing },
    )

    DisposableEffect(Unit) {
        onDispose {
            webView?.let { view ->
                view.stopLoading()
                view.clearHistory()
                view.removeAllViews()
                view.destroy()
            }
        }
    }

    LaunchedEffect(localPort) {
        val view = webView ?: return@LaunchedEffect
        val prefix = "http://127.0.0.1:$localPort"
        if (!view.url.orEmpty().startsWith(prefix)) {
            view.loadUrl(localPanelUrl(localPort))
        }
    }
}

private fun handleNavigation(context: Context, url: String, localPort: Int): Boolean {
    return when (navigationDecision(url, localPort)) {
        NavigationDecision.ALLOW -> false
        NavigationDecision.EXTERNAL -> {
            openExternally(context, url)
            true
        }
        NavigationDecision.BLOCK -> true
    }
}

private fun openExternally(context: Context, url: String) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url))
    try {
        context.startActivity(intent)
    } catch (_: ActivityNotFoundException) {
        // No hay navegador disponible; se descarta la navegación.
    }
}

private suspend fun downloadToUri(
    context: Context,
    download: PendingDownload,
    destination: Uri,
): Boolean = withContext(Dispatchers.IO) {
    var connection: HttpURLConnection? = null
    try {
        connection = (URL(download.url).openConnection() as HttpURLConnection).apply {
            connectTimeout = 15_000
            readTimeout = 60_000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", download.userAgent ?: "KaraKordAndroid")
            download.cookie?.let { setRequestProperty("Cookie", it) }
        }
        if (connection.responseCode !in 200..299) return@withContext false
        val output = context.contentResolver.openOutputStream(destination) ?: return@withContext false
        output.use { out ->
            connection.inputStream.use { input -> input.copyTo(out) }
        }
        true
    } catch (_: Exception) {
        false
    } finally {
        connection?.disconnect()
    }
}
