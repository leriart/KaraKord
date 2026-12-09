package dev.karakord.panel.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.karakord.panel.storage.ProfileRepository
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class ProfilesViewModel(application: Application) : AndroidViewModel(application) {

    private val repository = ProfileRepository.get(application)
    val profiles: StateFlow<List<dev.karakord.panel.storage.Profile>> = repository.profiles

    private val _loading = MutableStateFlow(true)
    val loading: StateFlow<Boolean> = _loading.asStateFlow()

    init {
        refresh()
    }

    fun refresh() {
        viewModelScope.launch {
            repository.refresh()
            _loading.value = false
        }
    }

    fun delete(profileId: String) {
        viewModelScope.launch { repository.delete(profileId) }
    }
}
