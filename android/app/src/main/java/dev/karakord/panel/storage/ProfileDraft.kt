package dev.karakord.panel.storage

/**
 * Estado editable del formulario de perfil. Se mantiene como texto para
 * conservar exactamente lo que escribe la persona (incluidas contraseñas) y
 * poder validarlo con funciones puras, sin depender de Android.
 */
data class ProfileDraft(
    val existingId: String? = null,
    val createdAt: Long = 0L,
    val name: String = "",
    val sshHost: String = "",
    val sshPort: String = "22",
    val sshUser: String = "",
    val authMethod: AuthMethod = AuthMethod.PASSWORD,
    val sshPassword: String = "",
    val privateKey: String = "",
    val passphrase: String = "",
    val panelHost: String = "127.0.0.1",
    val panelPort: String = "8787",
    val panelUser: String = "",
    val panelPassword: String = "",
    val hostKeyFingerprint: String? = null,
    val hostKeyType: String? = null,
) {
    companion object {
        fun fromProfile(profile: Profile): ProfileDraft = ProfileDraft(
            existingId = profile.id,
            createdAt = profile.createdAt,
            name = profile.name,
            sshHost = profile.sshHost,
            sshPort = profile.sshPort.toString(),
            sshUser = profile.sshUser,
            authMethod = profile.authMethod,
            sshPassword = profile.sshPassword.orEmpty(),
            privateKey = profile.privateKey.orEmpty(),
            passphrase = profile.passphrase.orEmpty(),
            panelHost = profile.panelHost,
            panelPort = profile.panelPort.toString(),
            panelUser = profile.panelUser.orEmpty(),
            panelPassword = profile.panelPassword.orEmpty(),
            hostKeyFingerprint = profile.hostKeyFingerprint,
            hostKeyType = profile.hostKeyType,
        )
    }
}

enum class ProfileField {
    NAME,
    SSH_HOST,
    SSH_PORT,
    SSH_USER,
    SSH_PASSWORD,
    PRIVATE_KEY,
    PANEL_HOST,
    PANEL_PORT,
}

data class ProfileIssue(val field: ProfileField, val message: String)

object ProfileValidation {
    private val hostForbiddenChars = Regex("[\\s/@?#]")

    fun validateHost(host: String): String? {
        val value = host.trim()
        if (value.isEmpty()) return "El host es obligatorio."
        if (value.length > 253) return "El host es demasiado largo."
        if (value.contains("://")) return "Escribe solo el host, sin http:// ni https://."
        if (hostForbiddenChars.containsMatchIn(value)) {
            return "El host no puede contener espacios, «/», «@», «?» ni «#»."
        }
        return null
    }

    fun validatePort(raw: String): String? {
        val value = raw.trim()
        if (value.isEmpty()) return "El puerto es obligatorio."
        val port = value.toIntOrNull() ?: return "El puerto debe ser un número."
        if (port !in 1..65535) return "El puerto debe estar entre 1 y 65535."
        return null
    }

    fun parsePort(raw: String): Int? = raw.trim().toIntOrNull()?.takeIf { it in 1..65535 }

    fun validate(draft: ProfileDraft): List<ProfileIssue> {
        val issues = mutableListOf<ProfileIssue>()
        if (draft.name.trim().isEmpty()) {
            issues += ProfileIssue(ProfileField.NAME, "Ponle un nombre al perfil.")
        } else if (draft.name.trim().length > 60) {
            issues += ProfileIssue(ProfileField.NAME, "El nombre no puede superar 60 caracteres.")
        }
        validateHost(draft.sshHost)?.let { issues += ProfileIssue(ProfileField.SSH_HOST, it) }
        validatePort(draft.sshPort)?.let { issues += ProfileIssue(ProfileField.SSH_PORT, it) }
        if (draft.sshUser.trim().isEmpty()) {
            issues += ProfileIssue(ProfileField.SSH_USER, "El usuario SSH es obligatorio.")
        } else if (draft.sshUser.contains(Regex("\\s"))) {
            issues += ProfileIssue(ProfileField.SSH_USER, "El usuario SSH no puede contener espacios.")
        }
        when (draft.authMethod) {
            AuthMethod.PASSWORD -> if (draft.sshPassword.isEmpty()) {
                issues += ProfileIssue(ProfileField.SSH_PASSWORD, "Escribe la contraseña SSH.")
            }
            AuthMethod.PRIVATE_KEY -> if (draft.privateKey.trim().isEmpty()) {
                issues += ProfileIssue(ProfileField.PRIVATE_KEY, "Pega o importa una clave privada.")
            }
        }
        validateHost(draft.panelHost)?.let { issues += ProfileIssue(ProfileField.PANEL_HOST, it) }
        validatePort(draft.panelPort)?.let { issues += ProfileIssue(ProfileField.PANEL_PORT, it) }
        return issues
    }

    fun toProfile(draft: ProfileDraft): Profile = Profile(
        id = draft.existingId ?: java.util.UUID.randomUUID().toString(),
        name = draft.name.trim(),
        sshHost = draft.sshHost.trim(),
        sshPort = parsePort(draft.sshPort) ?: 22,
        sshUser = draft.sshUser.trim(),
        authMethod = draft.authMethod,
        sshPassword = draft.sshPassword.takeIf { draft.authMethod == AuthMethod.PASSWORD },
        privateKey = draft.privateKey.takeIf { draft.authMethod == AuthMethod.PRIVATE_KEY },
        passphrase = draft.passphrase.takeIf { draft.authMethod == AuthMethod.PRIVATE_KEY && it.isNotEmpty() },
        panelHost = draft.panelHost.trim(),
        panelPort = parsePort(draft.panelPort) ?: 8787,
        panelUser = draft.panelUser.trim().takeIf { it.isNotEmpty() },
        panelPassword = draft.panelPassword.takeIf { it.isNotEmpty() },
        hostKeyFingerprint = draft.hostKeyFingerprint,
        hostKeyType = draft.hostKeyType,
        createdAt = draft.createdAt.takeIf { it > 0 } ?: System.currentTimeMillis(),
    )
}
