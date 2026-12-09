package dev.karakord.panel.web

import java.net.URI

enum class NavigationDecision {
    ALLOW,
    EXTERNAL,
    BLOCK,
}

fun localPanelUrl(port: Int): String = "http://127.0.0.1:$port/"

/**
 * Solo se permite navegar dentro del panel local. Cualquier otro destino HTTP(S)
 * se abre fuera del WebView y los esquemas peligrosos se bloquean.
 */
fun isAllowedPanelUrl(url: String, localPort: Int): Boolean {
    if (localPort !in 1..65535) return false
    if (url == "about:blank") return true
    val uri = try {
        URI(url)
    } catch (_: Exception) {
        return false
    }
    if (!uri.scheme.equals("http", ignoreCase = true)) return false
    if (uri.userInfo != null) return false
    if (uri.host != "127.0.0.1") return false
    if (uri.port != localPort) return false
    return true
}

fun navigationDecision(url: String, localPort: Int): NavigationDecision {
    if (isAllowedPanelUrl(url, localPort)) return NavigationDecision.ALLOW
    val scheme = try {
        URI(url).scheme?.lowercase()
    } catch (_: Exception) {
        null
    }
    return when (scheme) {
        "http", "https", "mailto", "tel" -> NavigationDecision.EXTERNAL
        else -> NavigationDecision.BLOCK
    }
}
