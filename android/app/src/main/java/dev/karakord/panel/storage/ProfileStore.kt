package dev.karakord.panel.storage

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Persistencia de perfiles en un JSON privado de la app. Los campos sensibles
 * se cifran individualmente con [CryptoBox]; nunca se escriben en claro.
 */
class ProfileStore(
    context: Context,
    private val crypto: CryptoBox = CryptoBox(),
) {
    private val file = File(context.applicationContext.filesDir, FILE_NAME)
    private val lock = Any()
    private val warnedDecryptFailure = AtomicBoolean(false)

    suspend fun list(): List<Profile> = withContext(Dispatchers.IO) {
        synchronized(lock) { readLocked() }
    }

    suspend fun upsert(profile: Profile) = withContext(Dispatchers.IO) {
        synchronized(lock) {
            val current = readLocked().toMutableList()
            val index = current.indexOfFirst { it.id == profile.id }
            if (index >= 0) {
                current[index] = profile.copy(createdAt = current[index].createdAt)
            } else {
                current += profile
            }
            writeLocked(current)
        }
    }

    suspend fun delete(id: String) = withContext(Dispatchers.IO) {
        synchronized(lock) {
            writeLocked(readLocked().filterNot { it.id == id })
        }
    }

    suspend fun updateFingerprint(id: String, fingerprint: String, keyType: String) =
        withContext(Dispatchers.IO) {
            synchronized(lock) {
                val current = readLocked().toMutableList()
                val index = current.indexOfFirst { it.id == id }
                if (index >= 0) {
                    current[index] = current[index].copy(
                        hostKeyFingerprint = fingerprint,
                        hostKeyType = keyType,
                    )
                    writeLocked(current)
                }
            }
        }

    suspend fun clear() = withContext(Dispatchers.IO) {
        synchronized(lock) {
            if (file.exists()) file.delete()
            runCatching { crypto.deleteKey() }
        }
    }

    private fun readLocked(): List<Profile> {
        if (!file.exists()) return emptyList()
        return try {
            val root = JSONObject(file.readText(Charsets.UTF_8))
            val array = root.optJSONArray("profiles") ?: JSONArray()
            (0 until array.length()).mapNotNull { index ->
                runCatching { parseProfile(array.getJSONObject(index)) }.getOrNull()
            }
        } catch (error: Exception) {
            Log.w(TAG, "No se pudo leer el almacén de perfiles; se empieza vacío.")
            emptyList()
        }
    }

    private fun parseProfile(json: JSONObject): Profile {
        val authMethod = runCatching {
            AuthMethod.valueOf(json.optString("authMethod", AuthMethod.PASSWORD.name))
        }.getOrDefault(AuthMethod.PASSWORD)
        val secrets = json.optJSONObject("secrets") ?: JSONObject()
        return Profile(
            id = json.getString("id"),
            name = json.getString("name"),
            sshHost = json.getString("sshHost"),
            sshPort = json.optInt("sshPort", 22),
            sshUser = json.getString("sshUser"),
            authMethod = authMethod,
            sshPassword = decryptSecret(secrets, "sshPassword"),
            privateKey = decryptSecret(secrets, "privateKey"),
            passphrase = decryptSecret(secrets, "passphrase"),
            panelHost = json.optString("panelHost", "127.0.0.1"),
            panelPort = json.optInt("panelPort", 8787),
            panelUser = json.optString("panelUser").takeIf { it.isNotEmpty() },
            panelPassword = decryptSecret(secrets, "panelPassword"),
            hostKeyFingerprint = json.optString("hostKeyFingerprint").takeIf { it.isNotEmpty() },
            hostKeyType = json.optString("hostKeyType").takeIf { it.isNotEmpty() },
            createdAt = json.optLong("createdAt", 0L),
        )
    }

    private fun decryptSecret(secrets: JSONObject, key: String): String? {
        val encrypted = secrets.optString(key)
        if (encrypted.isEmpty()) return null
        val plain = crypto.decrypt(encrypted)
        if (plain == null && warnedDecryptFailure.compareAndSet(false, true)) {
            Log.w(TAG, "Un secreto guardado no se pudo descifrar; se pedirá de nuevo.")
        }
        return plain
    }

    private fun writeLocked(profiles: List<Profile>) {
        val array = JSONArray()
        profiles.forEach { profile -> array.put(profileToJson(profile)) }
        val root = JSONObject()
            .put("version", FORMAT_VERSION)
            .put("profiles", array)

        val temp = File(file.parentFile, "${file.name}.tmp")
        temp.writeText(root.toString(2), Charsets.UTF_8)
        if (!temp.renameTo(file)) {
            file.writeText(root.toString(2), Charsets.UTF_8)
            temp.delete()
        }
    }

    private fun profileToJson(profile: Profile): JSONObject {
        val secrets = JSONObject()
        profile.sshPassword?.takeIf { it.isNotEmpty() }?.let {
            secrets.put("sshPassword", crypto.encrypt(it))
        }
        profile.privateKey?.takeIf { it.isNotEmpty() }?.let {
            secrets.put("privateKey", crypto.encrypt(it))
        }
        profile.passphrase?.takeIf { it.isNotEmpty() }?.let {
            secrets.put("passphrase", crypto.encrypt(it))
        }
        profile.panelPassword?.takeIf { it.isNotEmpty() }?.let {
            secrets.put("panelPassword", crypto.encrypt(it))
        }
        return JSONObject()
            .put("id", profile.id)
            .put("name", profile.name)
            .put("sshHost", profile.sshHost)
            .put("sshPort", profile.sshPort)
            .put("sshUser", profile.sshUser)
            .put("authMethod", profile.authMethod.name)
            .put("secrets", secrets)
            .put("panelHost", profile.panelHost)
            .put("panelPort", profile.panelPort)
            .put("panelUser", profile.panelUser.orEmpty())
            .put("hostKeyFingerprint", profile.hostKeyFingerprint.orEmpty())
            .put("hostKeyType", profile.hostKeyType.orEmpty())
            .put("createdAt", profile.createdAt)
    }

    private companion object {
        const val TAG = "ProfileStore"
        const val FILE_NAME = "profiles.json"
        const val FORMAT_VERSION = 1
    }
}
