package dev.karakord.panel.storage

import android.content.Context

/**
 * Ajustes no sensibles en SharedPreferences normales. Nunca se guardan
 * contraseñas, claves ni passphrases aquí.
 */
class SettingsStore private constructor(context: Context) {

    private val prefs = context.applicationContext
        .getSharedPreferences("karakord_settings", Context.MODE_PRIVATE)

    var biometricEnabled: Boolean
        get() = prefs.getBoolean(KEY_BIOMETRIC, false)
        set(value) = prefs.edit().putBoolean(KEY_BIOMETRIC, value).apply()

    var lastProfileId: String?
        get() = prefs.getString(KEY_LAST_PROFILE, null)
        set(value) = prefs.edit().putString(KEY_LAST_PROFILE, value).apply()

    /** Activa el bloqueo en el primer arranque solo si el dispositivo puede autenticarlo. */
    fun initializeBiometricDefault(canAuthenticate: Boolean) {
        if (!prefs.contains(KEY_BIOMETRIC)) {
            prefs.edit().putBoolean(KEY_BIOMETRIC, canAuthenticate).apply()
        }
        // Si el dispositivo dejó de tener bloqueo seguro, no se puede exigir biometría.
        if (biometricEnabled && !canAuthenticate) {
            biometricEnabled = false
        }
    }

    fun clear() {
        prefs.edit().clear().apply()
    }

    companion object {
        private const val KEY_BIOMETRIC = "biometric_enabled"
        private const val KEY_LAST_PROFILE = "last_profile_id"

        @Volatile
        private var instance: SettingsStore? = null

        fun get(context: Context): SettingsStore =
            instance ?: synchronized(this) {
                instance ?: SettingsStore(context).also { instance = it }
            }
    }
}
