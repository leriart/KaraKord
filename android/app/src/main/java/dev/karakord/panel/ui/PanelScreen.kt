package dev.karakord.panel.ui

import android.webkit.WebView
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PowerSettingsNew
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.service.TunnelService
import dev.karakord.panel.ssh.TunnelManager
import dev.karakord.panel.ssh.TunnelState
import dev.karakord.panel.web.PanelWebView

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PanelScreen(
    profileId: String,
    onBack: () -> Unit,
    onDisconnectToProfiles: () -> Unit,
) {
    val context = LocalContext.current
    val profiles by ProfileRepository.get(context).profiles.collectAsStateWithLifecycle()
    val state by TunnelManager.get(context).state.collectAsStateWithLifecycle()
    val profile = profiles.firstOrNull { it.id == profileId }

    var webView by remember { mutableStateOf<WebView?>(null) }
    var progress by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }
    var lastPort by rememberSaveable(profileId) { mutableStateOf<Int?>(null) }

    val connected = state as? TunnelState.Connected
    LaunchedEffect(connected?.localPort) {
        if (connected != null && connected.profileId == profileId) {
            lastPort = connected.localPort
        }
    }

    BackHandler {
        if (state is TunnelState.Connected && webView?.canGoBack() == true) {
            webView?.goBack()
        } else {
            onBack()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(profile?.name ?: "Panel") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver")
                    }
                },
                actions = {
                    IconButton(
                        onClick = {
                            TunnelService.disconnect(context)
                            onDisconnectToProfiles()
                        },
                    ) {
                        Icon(
                            Icons.Filled.PowerSettingsNew,
                            contentDescription = "Desconectar el túnel",
                        )
                    }
                },
            )
        },
    ) { padding ->
        Column(
            Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            if (progress in 1..99) {
                LinearProgressIndicator(
                    progress = { progress / 100f },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            Box(Modifier.fillMaxSize()) {
                if (lastPort != null && profile != null) {
                    PanelWebView(
                        localPort = lastPort!!,
                        panelUser = profile.panelUser,
                        panelPassword = profile.panelPassword,
                        onWebViewCreated = { webView = it },
                        onProgress = {
                            progress = it
                            if (it >= 100) refreshing = false
                        },
                        onPageFinished = { refreshing = false },
                        refreshing = refreshing,
                        onRefresh = {
                            val view = webView
                            if (view != null) {
                                refreshing = true
                                view.reload()
                            } else {
                                refreshing = false
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }

                if (state !is TunnelState.Connected && lastPort == null) {
                    TunnelClosedMessage(
                        state = state,
                        profileMissing = profile == null,
                        onBack = onBack,
                    )
                } else if (state !is TunnelState.Connected) {
                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.94f),
                    ) {
                        TunnelClosedMessage(
                            state = state,
                            profileMissing = profile == null,
                            onBack = onBack,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TunnelClosedMessage(
    state: TunnelState,
    profileMissing: Boolean,
    onBack: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = androidx.compose.foundation.layout.Arrangement.Center,
    ) {
        if (state is TunnelState.Connecting || state is TunnelState.Reconnecting) {
            CircularProgressIndicator()
            Spacer(Modifier.height(16.dp))
            Text(
                if (state is TunnelState.Connecting) {
                    "Conectando con el servidor…"
                } else {
                    "Reconectando el túnel…"
                },
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
            )
        } else {
            Icon(
                Icons.Filled.Lock,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
            )
            Spacer(Modifier.height(12.dp))
            Text(
                if (profileMissing) "El perfil ya no existe" else "El túnel está cerrado",
                style = MaterialTheme.typography.titleMedium,
                textAlign = TextAlign.Center,
            )
            Spacer(Modifier.height(8.dp))
            Text(
                when (state) {
                    is TunnelState.Error -> state.message
                    is TunnelState.HostKeyChanged ->
                        "La huella del servidor cambió y la conexión está bloqueada."
                    else -> "Vuelve a la pantalla de conexión para abrir el panel."
                },
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(20.dp))
            Button(onClick = onBack, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Volver a la conexión")
            }
        }
    }
}
