package dev.karakord.panel.web

import java.net.URI
import java.net.URLDecoder

/**
 * Nombre de archivo seguro para una descarga del panel. Usa el nombre sugerido
 * por `Content-Disposition` o, si no hay, el último segmento de la URL.
 */
fun downloadFileName(contentDisposition: String?, url: String, mimeType: String?): String {
    val extended = contentDisposition
        ?.substringAfter("filename*=", missingDelimiterValue = "")
        ?.takeIf { it.isNotBlank() }
        ?.substringAfter("''", missingDelimiterValue = "")
        ?.trim('"', ' ')
        ?.let { encoded ->
            runCatching { URLDecoder.decode(encoded, "UTF-8") }.getOrDefault(encoded)
        }
    val fromHeader = extended
        ?: contentDisposition
            ?.substringAfter("filename=", missingDelimiterValue = "")
            ?.trim('"', ' ')
            ?.takeIf { it.isNotBlank() }

    val candidate = fromHeader?.takeIf { it.isNotBlank() }
        ?: runCatching { URI(url).path?.substringAfterLast('/') }.getOrNull()
        ?: ""
    val clean = candidate
        .substringAfterLast('/')
        .substringAfterLast('\\')
        .replace(Regex("[\\u0000-\\u001f]"), "")
        .trim()
        .take(120)
    if (clean.isNotEmpty()) return clean

    return when {
        mimeType?.contains("json", ignoreCase = true) == true -> "karakord-export.json"
        mimeType?.contains("csv", ignoreCase = true) == true -> "karakord-export.csv"
        else -> "karakord-descarga"
    }
}
