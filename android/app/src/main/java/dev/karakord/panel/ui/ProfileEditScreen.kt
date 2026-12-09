package dev.karakord.panel.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import dev.karakord.panel.storage.AuthMethod
import dev.karakord.panel.storage.ProfileField
import dev.karakord.panel.service.TunnelService
import dev.karakord.panel.ssh.TunnelManager
import dev.karakord.panel.ssh.TunnelState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ProfileEditScreen(
    profileId: String,
    onDone: () -> Unit,
    viewModel: ProfileEditViewModel = viewModel(key = "edit-$profileId"),
) {
    val ui by viewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    val tunnelState by TunnelManager.get(context).state.collectAsStateWithLifecycle()
    var showDeleteDialog by remember { mutableStateOf(false) }
    var importError by remember { mutableStateOf<String?>(null) }
    var showSshPassword by remember { mutableStateOf(false) }
    var showPanelPassword by remember { mutableStateOf(false) }
    var showPrivateKey by remember { mutableStateOf(false) }

    LaunchedEffect(profileId) { viewModel.load(profileId) }
    LaunchedEffect(ui.saved, ui.deleted) {
        if (ui.saved || ui.deleted) onDone()
    }

    val importKey = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            scope.launch {
                try {
                    val text = withContext(Dispatchers.IO) {
                        context.contentResolver.openInputStream(uri)?.use {
                            it.readBytes().toString(Charsets.UTF_8)
                        }
                    }
                    if (text.isNullOrBlank()) {
                        importError = "El archivo está vacío o no se pudo leer."
                    } else {
                        viewModel.updateDraft(ui.draft.copy(privateKey = text))
                        importError = null
                    }
                } catch (_: Exception) {
                    importError = "No se pudo leer el archivo seleccionado."
                }
            }
        }
    }

    fun issue(field: ProfileField): String? =
        ui.issues.firstOrNull { it.field == field }?.message

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(if (profileId == ProfileEditViewModel.NEW_PROFILE) "Nuevo perfil" else "Editar perfil")
                },
                navigationIcon = {
                    IconButton(onClick = onDone) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Volver")
                    }
                },
                actions = {
                    TextButton(onClick = viewModel::save) {
                        Text("Guardar")
                    }
                },
            )
        },
    ) { padding ->
        when {
            ui.loading -> Box(
                Modifier
                    .fillMaxSize()
                    .padding(padding),
                contentAlignment = Alignment.Center,
            ) { CircularProgressIndicator() }

            ui.loadError != null -> Column(
                Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .padding(24.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(ui.loadError.orEmpty(), style = MaterialTheme.typography.bodyLarge)
                Spacer(Modifier.height(16.dp))
                Button(onClick = onDone) { Text("Volver") }
            }

            else -> Column(
                Modifier
                    .fillMaxSize()
                    .padding(padding)
                    .verticalScroll(rememberScrollState())
                    .imePadding()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                SectionTitle("Servidor SSH")
                OutlinedTextField(
                    value = ui.draft.name,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(name = it)) },
                    label = { Text("Nombre del perfil") },
                    placeholder = { Text("VPS de casa") },
                    singleLine = true,
                    isError = issue(ProfileField.NAME) != null,
                    supportingText = issue(ProfileField.NAME)?.let { { Text(it) } },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.sshHost,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(sshHost = it)) },
                    label = { Text("Host SSH") },
                    placeholder = { Text("<host-o-ip>") },
                    singleLine = true,
                    isError = issue(ProfileField.SSH_HOST) != null,
                    supportingText = issue(ProfileField.SSH_HOST)?.let { { Text(it) } },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.sshPort,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(sshPort = it)) },
                    label = { Text("Puerto SSH") },
                    singleLine = true,
                    isError = issue(ProfileField.SSH_PORT) != null,
                    supportingText = issue(ProfileField.SSH_PORT)?.let { { Text(it) } },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.sshUser,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(sshUser = it)) },
                    label = { Text("Usuario SSH") },
                    singleLine = true,
                    isError = issue(ProfileField.SSH_USER) != null,
                    supportingText = issue(ProfileField.SSH_USER)?.let { { Text(it) } },
                    modifier = Modifier.fillMaxWidth(),
                )

                SectionTitle("Autenticación")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    FilterChip(
                        selected = ui.draft.authMethod == AuthMethod.PASSWORD,
                        onClick = {
                            viewModel.updateDraft(ui.draft.copy(authMethod = AuthMethod.PASSWORD))
                        },
                        label = { Text("Contraseña") },
                    )
                    FilterChip(
                        selected = ui.draft.authMethod == AuthMethod.PRIVATE_KEY,
                        onClick = {
                            viewModel.updateDraft(ui.draft.copy(authMethod = AuthMethod.PRIVATE_KEY))
                        },
                        label = { Text("Clave privada") },
                    )
                }

                if (ui.draft.authMethod == AuthMethod.PASSWORD) {
                    OutlinedTextField(
                        value = ui.draft.sshPassword,
                        onValueChange = { viewModel.updateDraft(ui.draft.copy(sshPassword = it)) },
                        label = { Text("Contraseña SSH") },
                        singleLine = true,
                        isError = issue(ProfileField.SSH_PASSWORD) != null,
                        supportingText = issue(ProfileField.SSH_PASSWORD)?.let { { Text(it) } },
                        visualTransformation = if (showSshPassword) {
                            VisualTransformation.None
                        } else {
                            PasswordVisualTransformation()
                        },
                        trailingIcon = {
                            IconButton(onClick = { showSshPassword = !showSshPassword }) {
                                Icon(
                                    if (showSshPassword) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                                    contentDescription = if (showSshPassword) {
                                        "Ocultar contraseña SSH"
                                    } else {
                                        "Mostrar contraseña SSH"
                                    },
                                )
                            }
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                } else {
                    OutlinedTextField(
                        value = ui.draft.privateKey,
                        onValueChange = {
                            viewModel.updateDraft(ui.draft.copy(privateKey = it))
                            importError = null
                        },
                        label = { Text("Clave privada (PEM u OpenSSH)") },
                        minLines = 4,
                        maxLines = 10,
                        textStyle = MaterialTheme.typography.bodySmall.copy(
                            fontFamily = FontFamily.Monospace,
                        ),
                        isError = issue(ProfileField.PRIVATE_KEY) != null,
                        supportingText = issue(ProfileField.PRIVATE_KEY)?.let { { Text(it) } },
                        visualTransformation = if (showPrivateKey) {
                            VisualTransformation.None
                        } else {
                            PasswordVisualTransformation()
                        },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            onClick = { importKey.launch("*/*") },
                            modifier = Modifier.heightIn(min = 48.dp),
                        ) {
                            Icon(Icons.Filled.Fingerprint, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text("Importar archivo")
                        }
                        TextButton(onClick = { showPrivateKey = !showPrivateKey }) {
                            Text(if (showPrivateKey) "Ocultar clave" else "Mostrar clave")
                        }
                    }
                    importError?.let {
                        Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
                    }
                    OutlinedTextField(
                        value = ui.draft.passphrase,
                        onValueChange = { viewModel.updateDraft(ui.draft.copy(passphrase = it)) },
                        label = { Text("Passphrase de la clave (opcional)") },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }

                SectionTitle("Panel web remoto")
                Text(
                    "Host y puerto vistos desde el VPS. Normalmente el panel escucha " +
                        "en 127.0.0.1:8787.",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(
                    value = ui.draft.panelHost,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(panelHost = it)) },
                    label = { Text("Host del panel") },
                    singleLine = true,
                    isError = issue(ProfileField.PANEL_HOST) != null,
                    supportingText = issue(ProfileField.PANEL_HOST)?.let { { Text(it) } },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.panelPort,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(panelPort = it)) },
                    label = { Text("Puerto del panel") },
                    singleLine = true,
                    isError = issue(ProfileField.PANEL_PORT) != null,
                    supportingText = issue(ProfileField.PANEL_PORT)?.let { { Text(it) } },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.panelUser,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(panelUser = it)) },
                    label = { Text("Usuario del panel (opcional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = ui.draft.panelPassword,
                    onValueChange = { viewModel.updateDraft(ui.draft.copy(panelPassword = it)) },
                    label = { Text("Contraseña del panel (opcional)") },
                    singleLine = true,
                    visualTransformation = if (showPanelPassword) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    trailingIcon = {
                        IconButton(onClick = { showPanelPassword = !showPanelPassword }) {
                            Icon(
                                if (showPanelPassword) Icons.Filled.VisibilityOff else Icons.Filled.Visibility,
                                contentDescription = if (showPanelPassword) {
                                    "Ocultar contraseña del panel"
                                } else {
                                    "Mostrar contraseña del panel"
                                },
                            )
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
                )

                if (ui.draft.hostKeyFingerprint != null) {
                    Card(Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Filled.Fingerprint, contentDescription = null)
                                Spacer(Modifier.width(8.dp))
                                Text("Huella del servidor", style = MaterialTheme.typography.titleSmall)
                            }
                            Spacer(Modifier.height(8.dp))
                            Text(
                                ui.draft.hostKeyType ?: "Clave SSH",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                ui.draft.hostKeyFingerprint.orEmpty(),
                                fontFamily = FontFamily.Monospace,
                                style = MaterialTheme.typography.bodySmall,
                            )
                            Spacer(Modifier.height(8.dp))
                            OutlinedButton(
                                onClick = viewModel::clearFingerprint,
                                modifier = Modifier.heightIn(min = 48.dp),
                            ) {
                                Icon(Icons.Filled.Delete, contentDescription = null)
                                Spacer(Modifier.width(8.dp))
                                Text("Borrar huella guardada")
                            }
                            Text(
                                "Si la borras, la próxima conexión volverá a pedir confirmación " +
                                    "y aceptará una huella distinta. Hazlo solo si sabes que la " +
                                    "clave del servidor cambió de forma legítima.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    }
                }

                ui.saveError?.let {
                    Text(it, color = MaterialTheme.colorScheme.error)
                }
                Button(
                    onClick = viewModel::save,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 48.dp),
                ) { Text("Guardar perfil") }

                if (ui.draft.existingId != null) {
                    TextButton(
                        onClick = { showDeleteDialog = true },
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 48.dp),
                    ) {
                        Text("Eliminar perfil", color = MaterialTheme.colorScheme.error)
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    if (showDeleteDialog) {
        AlertDialog(
            onDismissRequest = { showDeleteDialog = false },
            title = { Text("Eliminar perfil") },
            text = { Text("Se borrarán el perfil y sus credenciales cifradas del dispositivo.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        if ((tunnelState as? TunnelState.Connected)?.profileId ==
                            ui.draft.existingId
                        ) {
                            TunnelService.disconnect(context)
                        }
                        viewModel.delete()
                        showDeleteDialog = false
                    },
                ) { Text("Eliminar", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteDialog = false }) { Text("Cancelar") }
            },
        )
    }
}

@Composable
private fun SectionTitle(text: String) {
    Spacer(Modifier.height(4.dp))
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.primary,
    )
}
