package dev.karakord.panel.ui

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.karakord.panel.storage.ProfileDraft
import dev.karakord.panel.storage.ProfileIssue
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.storage.ProfileValidation
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class ProfileEditUiState(
    val loading: Boolean = true,
    val draft: ProfileDraft = ProfileDraft(),
    val issues: List<ProfileIssue> = emptyList(),
    val saveError: String? = null,
    val saved: Boolean = false,
    val deleted: Boolean = false,
    val loadError: String? = null,
)

class ProfileEditViewModel(application: Application) : AndroidViewModel(application) {

    private val repository = ProfileRepository.get(application)
    private val _state = MutableStateFlow(ProfileEditUiState())
    val state: StateFlow<ProfileEditUiState> = _state.asStateFlow()

    private var loadedFor: String? = null

    fun load(profileId: String) {
        if (loadedFor == profileId) return
        loadedFor = profileId
        if (profileId == NEW_PROFILE) {
            _state.value = ProfileEditUiState(loading = false)
            return
        }
        viewModelScope.launch {
            val profile = repository.get(profileId)
            if (profile == null) {
                _state.update {
                    it.copy(
                        loading = false,
                        loadError = "El perfil ya no existe o no se pudo leer.",
                    )
                }
            } else {
                _state.value = ProfileEditUiState(
                    loading = false,
                    draft = ProfileDraft.fromProfile(profile),
                )
            }
        }
    }

    fun updateDraft(draft: ProfileDraft) {
        _state.update { it.copy(draft = draft, issues = emptyList(), saveError = null) }
    }

    fun save() {
        val current = _state.value
        val issues = ProfileValidation.validate(current.draft)
        if (issues.isNotEmpty()) {
            _state.update { it.copy(issues = issues) }
            return
        }
        viewModelScope.launch {
            try {
                repository.save(ProfileValidation.toProfile(current.draft))
                _state.update { it.copy(saved = true) }
            } catch (_: Exception) {
                _state.update {
                    it.copy(saveError = "No se pudo guardar el perfil. Inténtalo de nuevo.")
                }
            }
        }
    }

    fun delete() {
        val id = _state.value.draft.existingId ?: return
        viewModelScope.launch {
            repository.delete(id)
            _state.update { it.copy(deleted = true) }
        }
    }

    fun clearFingerprint() {
        _state.update {
            it.copy(
                draft = it.draft.copy(hostKeyFingerprint = null, hostKeyType = null),
                saveError = null,
            )
        }
    }

    companion object {
        const val NEW_PROFILE = "new"
    }
}
