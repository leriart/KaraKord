package dev.karakord.panel.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Edit
import androidx.compose.material.icons.filled.Error
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Sync
import androidx.compose.material.icons.filled.Wifi
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.karakord.panel.storage.Profile
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.ssh.TunnelManager
import dev.karakord.panel.ssh.TunnelState
import dev.karakord.panel.service.TunnelService

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ConnectionScreen(
    profileId: String,
    onOpenPanel: () -> Unit,
    onEditProfile: () -> Unit,
    onBack: () -> Unit,
    requireAuthThen: (() -> Unit) -> Unit,
) {
    val context = LocalContext.current
    val profiles by ProfileRepository.get(context).profiles.collectAsStateWithLifecycle()
    val state by TunnelManager.get(context).state.collectAsStateWithLifecycle()
    val profile = profiles.firstOrNull { it.id == profileId }
    var autoOpened by rememberSaveable(profileId) { mutableStateOf(false) }

    LaunchedEffect(state) {
        if (state is TunnelState.Connected && !autoOpened) {
            autoOpened = true
            onOpenPanel()
        }
        if (state !is TunnelState.Connected) autoOpened = false
    }

    val isThisProfile = when (state) {
        is TunnelState.Connecting -> (state as TunnelState.Connecting).profileId == profileId
        is TunnelState.WaitingHostKey -> (state as TunnelState.WaitingHostKey).profileId == profileId
        is TunnelState.Connected -> (state as TunnelState.Connected).profileId == profileId
        is TunnelState.Reconnecting -> (state as TunnelState.Reconnecting).profileId == profileId
        is TunnelState.HostKeyChanged -> (state as TunnelState.HostKeyChanged).profileId == profileId
        is TunnelState.Error -> (state as TunnelState.Error).profileId.let { it == null || it == profileId }
        else -> true
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(profile?.name ?: "Conexión") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver")
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            if (profile == null) {
                Text("El perfil ya no existe.")
                Button(onClick = onBack) { Text("Volver") }
                return@Column
            }

            if (!isThisProfile) {
                Card(Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp)) {
                        Text("Hay otro perfil conectado", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "Desconéctalo antes de abrir «${profile.name}».",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                        Spacer(Modifier.height(12.dp))
                        Button(
                            onClick = { TunnelService.disconnect(context) },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) { Text("Desconectar el otro perfil") }
                    }
                }
                return@Column
            }

            when (val current = state) {
                is TunnelState.Connecting -> StatusConnecting(current)
                is TunnelState.WaitingHostKey -> StatusWaitingHostKey(
                    state = current,
                    onAccept = { TunnelManager.get(context).confirmHostKey(true) },
                    onReject = { TunnelManager.get(context).confirmHostKey(false) },
                )
                is TunnelState.Connected -> StatusConnected(
                    state = current,
                    onOpenPanel = onOpenPanel,
                    onDisconnect = { TunnelService.disconnect(context) },
                )
                is TunnelState.Reconnecting -> StatusReconnecting(current)
                is TunnelState.HostKeyChanged -> StatusHostKeyChanged(
                    state = current,
                    onEditProfile = onEditProfile,
                    onDisconnect = { TunnelService.disconnect(context) },
                )
                is TunnelState.Error -> StatusError(
                    state = current,
                    onRetry = {
                        requireAuthThen { TunnelService.start(context, profileId) }
                    },
                    onDisconnect = { TunnelService.disconnect(context) },
                )
                is TunnelState.Idle -> StatusIdle(
                    profile = profile,
                    onConnect = {
                        requireAuthThen { TunnelService.start(context, profileId) }
                    },
                )
            }

            HorizontalDivider()
            Text(
                "Servidor SSH: ${profile.sshUser}@${profile.sshHost}:${profile.sshPort}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Text(
                "Panel remoto: ${profile.panelHost}:${profile.panelPort}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (state is TunnelState.Connected) {
                TextButton(
                    onClick = onEditProfile,
                    modifier = Modifier.heightIn(min = 48.dp),
                ) {
                    Icon(Icons.Filled.Edit, contentDescription = null)
                    Spacer(Modifier.width(8.dp))
                    Text("Editar este perfil")
                }
            }
        }
    }
}

@Composable
private fun StatusIdle(profile: Profile, onConnect: () -> Unit) {
    StatusCard(icon = Icons.Filled.Lock, title = "Sin conexión") {
        Text(
            "El túnel está cerrado. Al conectar se abrirá un puerto local " +
                "y el panel se mostrará dentro de la app.",
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(16.dp))
        Button(onClick = onConnect, modifier = Modifier.heightIn(min = 48.dp)) {
            Icon(Icons.Filled.PlayArrow, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text("Conectar")
        }
    }
}

@Composable
private fun StatusConnecting(state: TunnelState.Connecting) {
    StatusCard(icon = Icons.Filled.Sync, title = "Conectando…") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Spacer(Modifier.width(12.dp))
            Text(
                "Abriendo la sesión SSH con ${state.profileName}.",
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

@Composable
private fun StatusWaitingHostKey(
    state: TunnelState.WaitingHostKey,
    onAccept: () -> Unit,
    onReject: () -> Unit,
) {
    val context = LocalContext.current
    StatusCard(icon = Icons.Filled.Fingerprint, title = "Verifica la huella del servidor") {
        Text(
            "Es la primera conexión con este perfil. Comprueba que la huella " +
                "coincida con la del VPS antes de confiar:",
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(12.dp))
        Text(
            state.keyType,
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            state.fingerprint,
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodySmall,
            fontWeight = FontWeight.Medium,
        )
        Spacer(Modifier.height(8.dp))
        TextButton(
            onClick = {
                val clipboard = context.getSystemService(android.content.ClipboardManager::class.java)
                clipboard?.setPrimaryClip(
                    android.content.ClipData.newPlainText("Huella SSH", state.fingerprint),
                )
                android.widget.Toast.makeText(context, "Huella copiada", android.widget.Toast.LENGTH_SHORT)
                    .show()
            },
        ) {
            Icon(Icons.Filled.ContentCopy, contentDescription = null)
            Spacer(Modifier.width(8.dp))
            Text("Copiar huella")
        }
        Text(
            "En el VPS puedes comprobarla con: ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onAccept, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Confiar y conectar")
            }
            OutlinedButton(onClick = onReject, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Cancelar")
            }
        }
    }
}

@Composable
private fun StatusConnected(
    state: TunnelState.Connected,
    onOpenPanel: () -> Unit,
    onDisconnect: () -> Unit,
) {
    StatusCard(icon = Icons.Filled.CheckCircle, title = "Conectado") {
        Text(
            "El panel está disponible en este dispositivo a través del túnel SSH.",
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            state.url,
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onOpenPanel, modifier = Modifier.heightIn(min = 48.dp)) {
                Icon(Icons.Filled.Wifi, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text("Abrir panel")
            }
            OutlinedButton(onClick = onDisconnect, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Desconectar")
            }
        }
    }
}

@Composable
private fun StatusReconnecting(state: TunnelState.Reconnecting) {
    StatusCard(icon = Icons.Filled.Sync, title = "Reconectando…") {
        Row(verticalAlignment = Alignment.CenterVertically) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Spacer(Modifier.width(12.dp))
            Text(
                "Intento ${state.attempt}: esperando ${state.seconds} s.",
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        Spacer(Modifier.height(8.dp))
        Text(state.reason, style = MaterialTheme.typography.bodySmall)
    }
}

@Composable
private fun StatusHostKeyChanged(
    state: TunnelState.HostKeyChanged,
    onEditProfile: () -> Unit,
    onDisconnect: () -> Unit,
) {
    StatusCard(
        icon = Icons.Filled.Error,
        title = "Huella del servidor cambiada",
        error = true,
    ) {
        Text(
            "La clave que presenta ${state.host} no coincide con la que guardaste. " +
                "Puede ser una suplantación. La conexión está bloqueada.",
            style = MaterialTheme.typography.bodyMedium,
        )
        Spacer(Modifier.height(8.dp))
        Text("Guardada:", style = MaterialTheme.typography.labelSmall)
        Text(
            state.expectedFingerprint,
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodySmall,
        )
        Text("Recibida ahora:", style = MaterialTheme.typography.labelSmall)
        Text(
            state.actualFingerprint,
            fontFamily = FontFamily.Monospace,
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(8.dp))
        Text(
            "Solo puedes continuar si borras la huella guardada desde la edición del perfil. " +
                "Hazlo únicamente si sabes que la clave del servidor cambió de forma legítima.",
            style = MaterialTheme.typography.bodySmall,
        )
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onEditProfile, modifier = Modifier.heightIn(min = 48.dp)) {
                Icon(Icons.Filled.Edit, contentDescription = null)
                Spacer(Modifier.width(8.dp))
                Text("Ir a editar perfil")
            }
            OutlinedButton(onClick = onDisconnect, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Desconectar")
            }
        }
    }
}

@Composable
private fun StatusError(
    state: TunnelState.Error,
    onRetry: () -> Unit,
    onDisconnect: () -> Unit,
) {
    StatusCard(icon = Icons.Filled.Error, title = "No se pudo conectar", error = true) {
        Text(state.message, style = MaterialTheme.typography.bodyMedium)
        Spacer(Modifier.height(16.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = onRetry, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Reintentar")
            }
            OutlinedButton(onClick = onDisconnect, modifier = Modifier.heightIn(min = 48.dp)) {
                Text("Desconectar")
            }
        }
    }
}

@Composable
private fun StatusCard(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    error: Boolean = false,
    content: @Composable ColumnScope.() -> Unit,
) {
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(
                    icon,
                    contentDescription = null,
                    tint = if (error) {
                        MaterialTheme.colorScheme.error
                    } else {
                        MaterialTheme.colorScheme.primary
                    },
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    title,
                    style = MaterialTheme.typography.titleMedium,
                    color = if (error) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                )
            }
            Spacer(Modifier.height(12.dp))
            content()
        }
    }
}
