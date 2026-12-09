package dev.karakord.panel.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.storage.SettingsStore
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class SettingsViewModel(application: Application) : AndroidViewModel(application) {

    private val settings = SettingsStore.get(application)
    private val repository = ProfileRepository.get(application)

    private val _biometricEnabled = MutableStateFlow(settings.biometricEnabled)
    val biometricEnabled: StateFlow<Boolean> = _biometricEnabled.asStateFlow()

    private val _dataCleared = MutableStateFlow(false)
    val dataCleared: StateFlow<Boolean> = _dataCleared.asStateFlow()

    fun setBiometricEnabled(enabled: Boolean) {
        settings.biometricEnabled = enabled
        _biometricEnabled.value = enabled
    }

    fun wipeEverything() {
        viewModelScope.launch {
            repository.wipe()
            settings.clear()
            _biometricEnabled.value = false
            _dataCleared.value = true
        }
    }
}
