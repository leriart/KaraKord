package dev.karakord.panel

import android.app.Application
import dev.karakord.panel.storage.ProfileRepository

class KaraKordApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        // Arranca la carga de perfiles en segundo plano sin bloquear el inicio.
        ProfileRepository.get(this)
    }
}
