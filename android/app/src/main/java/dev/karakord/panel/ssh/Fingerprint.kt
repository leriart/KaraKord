package dev.karakord.panel.ssh

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Base64

/** Huella SHA-256 en el formato de OpenSSH: `SHA256:<base64 sin relleno>`. */
fun sha256Fingerprint(keyBlob: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(keyBlob)
    val encoded = Base64.getEncoder().withoutPadding().encodeToString(digest)
    return "SHA256:$encoded"
}

/** Valida que el texto sea una huella SHA-256 OpenSSH de 32 bytes. */
fun isValidSha256Fingerprint(value: String): Boolean {
    if (!value.startsWith("SHA256:")) return false
    val encoded = value.removePrefix("SHA256:")
    if (encoded.isEmpty() || encoded.length > 64) return false
    if (!Regex("^[A-Za-z0-9+/]+$").matches(encoded)) return false
    return try {
        Base64.getDecoder().decode(encoded).size == 32
    } catch (_: IllegalArgumentException) {
        false
    }
}

/** Extrae el tipo de clave (`ssh-ed25519`, `rsa-sha2-512`, …) del blob SSH. */
fun hostKeyTypeFromBlob(keyBlob: ByteArray): String {
    if (keyBlob.size < 4) return "desconocido"
    val length = ((keyBlob[0].toInt() and 0xff) shl 24) or
        ((keyBlob[1].toInt() and 0xff) shl 16) or
        ((keyBlob[2].toInt() and 0xff) shl 8) or
        (keyBlob[3].toInt() and 0xff)
    if (length <= 0 || length > keyBlob.size - 4) return "desconocido"
    return String(keyBlob, 4, length, StandardCharsets.UTF_8)
}

/** Comparación en tiempo constante para evitar filtrar la huella por tiempos. */
fun fingerprintsMatch(expected: String, actual: String): Boolean = MessageDigest.isEqual(
    expected.toByteArray(StandardCharsets.UTF_8),
    actual.toByteArray(StandardCharsets.UTF_8),
)
