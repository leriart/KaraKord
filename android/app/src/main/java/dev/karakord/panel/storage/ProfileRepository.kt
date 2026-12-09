package dev.karakord.panel.storage

import android.content.Context
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/**
 * Fuente única de perfiles para la UI y el servicio. Mantiene un StateFlow con
 * la lista descifrada en memoria y delega la persistencia en [ProfileStore].
 */
class ProfileRepository private constructor(context: Context) {

    private val store = ProfileStore(context.applicationContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _profiles = MutableStateFlow<List<Profile>>(emptyList())
    val profiles: StateFlow<List<Profile>> = _profiles.asStateFlow()

    init {
        scope.launch { refresh() }
    }

    suspend fun refresh() {
        _profiles.value = store.list().sortedBy { it.name.lowercase() }
    }

    suspend fun get(id: String): Profile? {
        _profiles.value.firstOrNull { it.id == id }?.let { return it }
        val loaded = store.list().firstOrNull { it.id == id }
        if (loaded != null) refresh()
        return loaded
    }

    suspend fun save(profile: Profile) {
        store.upsert(profile)
        refresh()
    }

    suspend fun delete(id: String) {
        store.delete(id)
        refresh()
    }

    suspend fun updateFingerprint(id: String, fingerprint: String, keyType: String) {
        store.updateFingerprint(id, fingerprint, keyType)
        refresh()
    }

    /** Borra perfiles y la clave del Keystore que protegía sus secretos. */
    suspend fun wipe() {
        store.clear()
        _profiles.value = emptyList()
    }

    companion object {
        @Volatile
        private var instance: ProfileRepository? = null

        fun get(context: Context): ProfileRepository =
            instance ?: synchronized(this) {
                instance ?: ProfileRepository(context).also { instance = it }
            }
    }
}
