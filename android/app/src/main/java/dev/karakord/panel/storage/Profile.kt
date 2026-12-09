package dev.karakord.panel.storage

import java.util.UUID

enum class AuthMethod {
    PASSWORD,
    PRIVATE_KEY,
}

/**
 * Perfil completo tal como se usa en memoria. Los campos sensibles se guardan
 * cifrados en disco; esta clase solo contiene el texto plano mientras la app
 * está en ejecución.
 */
data class Profile(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val sshHost: String,
    val sshPort: Int = 22,
    val sshUser: String,
    val authMethod: AuthMethod = AuthMethod.PASSWORD,
    val sshPassword: String? = null,
    val privateKey: String? = null,
    val passphrase: String? = null,
    val panelHost: String = "127.0.0.1",
    val panelPort: Int = 8787,
    val panelUser: String? = null,
    val panelPassword: String? = null,
    val hostKeyFingerprint: String? = null,
    val hostKeyType: String? = null,
    val createdAt: Long = System.currentTimeMillis(),
)
