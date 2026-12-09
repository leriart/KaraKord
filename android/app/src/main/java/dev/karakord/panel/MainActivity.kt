package dev.karakord.panel

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import dev.karakord.panel.storage.SettingsStore
import dev.karakord.panel.ui.KaraKordApp
import dev.karakord.panel.ui.theme.KaraKordTheme

class MainActivity : FragmentActivity() {

    private lateinit var settings: SettingsStore
    private lateinit var biometricPrompt: BiometricPrompt
    private lateinit var promptInfo: BiometricPrompt.PromptInfo

    private var canAuthenticate = false
    private var pendingAuth: (() -> Unit)? = null

    // Estado de Compose para la pantalla de bloqueo.
    private var locked by mutableStateOf(false)
    private var authError by mutableStateOf<String?>(null)

    private val notificationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { /* Si se deniega, el túnel sigue funcionando sin notificación visible. */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        // Evita capturas de pantalla y miniaturas en Recientes: hay secretos en pantalla.
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)

        settings = SettingsStore.get(this)
        val authenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG or
            BiometricManager.Authenticators.DEVICE_CREDENTIAL
        canAuthenticate = BiometricManager.from(this).canAuthenticate(authenticators) ==
            BiometricManager.BIOMETRIC_SUCCESS
        settings.initializeBiometricDefault(canAuthenticate)
        locked = settings.biometricEnabled && canAuthenticate

        promptInfo = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Desbloquear KaraKord")
            .setSubtitle("Confirma tu identidad para acceder a las credenciales del panel.")
            .setAllowedAuthenticators(authenticators)
            .build()

        biometricPrompt = BiometricPrompt(
            this,
            ContextCompat.getMainExecutor(this),
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    super.onAuthenticationSucceeded(result)
                    authError = null
                    locked = false
                    val action = pendingAuth
                    pendingAuth = null
                    action?.invoke()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    super.onAuthenticationError(errorCode, errString)
                    authError = if (locked) {
                        "No se pudo verificar tu identidad. Inténtalo de nuevo."
                    } else {
                        "No se pudo verificar tu identidad antes de conectar."
                    }
                    if (!locked) {
                        android.widget.Toast.makeText(
                            this@MainActivity,
                            authError,
                            android.widget.Toast.LENGTH_LONG,
                        ).show()
                    }
                    pendingAuth = null
                }

                override fun onAuthenticationFailed() {
                    super.onAuthenticationFailed()
                    authError = "Huella no reconocida. Prueba otra vez."
                }
            },
        )

        setContent {
            KaraKordTheme {
                if (locked) {
                    LockScreen(
                        error = authError,
                        onUnlock = ::requestUnlock,
                    )
                    LaunchedEffect(Unit) { launchBiometric() }
                } else {
                    LaunchedEffect(Unit) { requestNotificationPermission() }
                    KaraKordApp(requireAuthThen = ::authenticateThenRun)
                }
            }
        }
    }

    private fun requestUnlock() {
        pendingAuth = { locked = false }
        launchBiometric()
    }

    private fun launchBiometric() {
        if (!canAuthenticate) {
            locked = false
            pendingAuth?.invoke()
            pendingAuth = null
            return
        }
        authError = null
        try {
            biometricPrompt.authenticate(promptInfo)
        } catch (_: Exception) {
            authError = "El bloqueo biométrico no está disponible en este dispositivo."
            if (!locked) pendingAuth = null
        }
    }

    private fun authenticateThenRun(action: () -> Unit) {
        if (!settings.biometricEnabled || !canAuthenticate) {
            action()
            return
        }
        pendingAuth = action
        launchBiometric()
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }
}

@Composable
private fun LockScreen(error: String?, onUnlock: () -> Unit) {
    Surface(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Icon(
                Icons.Filled.Lock,
                contentDescription = null,
                modifier = Modifier.size(64.dp),
                tint = MaterialTheme.colorScheme.primary,
            )
            Spacer(Modifier.height(20.dp))
            Text("KaraKord está bloqueado", style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(8.dp))
            Text(
                "Usa tu huella o la credencial del dispositivo para ver los perfiles " +
                    "y las credenciales cifradas.",
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (error != null) {
                Spacer(Modifier.height(12.dp))
                Text(
                    error,
                    color = MaterialTheme.colorScheme.error,
                    style = MaterialTheme.typography.bodyMedium,
                    textAlign = TextAlign.Center,
                )
            }
            Spacer(Modifier.height(24.dp))
            Button(
                onClick = onUnlock,
                modifier = Modifier.heightIn(min = 48.dp),
            ) {
                Text("Desbloquear")
            }
        }
    }
}
