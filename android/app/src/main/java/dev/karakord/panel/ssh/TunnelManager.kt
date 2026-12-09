package dev.karakord.panel.ssh

import android.content.Context
import com.jcraft.jsch.ChannelDirectTCPIP
import com.jcraft.jsch.HostKey
import com.jcraft.jsch.HostKeyRepository
import com.jcraft.jsch.JSch
import com.jcraft.jsch.Session
import com.jcraft.jsch.UserInfo
import dev.karakord.panel.storage.AuthMethod
import dev.karakord.panel.storage.Profile
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.web.localPanelUrl
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.atomic.AtomicInteger

private enum class FailureKind {
    UNREACHABLE,
    AUTH,
    KEY_FORMAT,
    REMOTE_PORT,
    HOST_KEY_REJECTED,
    UNKNOWN,
}

private class TunnelException(
    val kind: FailureKind,
    override val message: String,
    cause: Throwable? = null,
) : Exception(message, cause)

/**
 * Mantiene una única sesión SSH y su reenvío de puerto local. La UI y el
 * servicio en primer plano observan [state]; la verificación TOFU se resuelve
 * bloqueando el hilo de handshake hasta que la persona confirma la huella.
 */
class TunnelManager private constructor(context: Context) {

    private val repository = ProfileRepository.get(context.applicationContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val _state = MutableStateFlow<TunnelState>(TunnelState.Idle)
    val state: StateFlow<TunnelState> = _state.asStateFlow()

    private val generation = AtomicInteger(0)

    @Volatile
    private var job: Job? = null

    @Volatile
    private var session: Session? = null

    @Volatile
    private var connectingSession: Session? = null

    @Volatile
    private var pendingHostKey: CompletableDeferred<Boolean>? = null

    @Volatile
    private var rejectedHostKey = false

    @Volatile
    private var changedHostKey: TunnelState.HostKeyChanged? = null

    @Volatile
    private var userDisconnect = false

    fun connect(profile: Profile) {
        val currentGeneration = generation.incrementAndGet()
        userDisconnect = false
        rejectedHostKey = false
        changedHostKey = null
        job?.cancel()
        closeSession(connectingSession)
        connectingSession = null
        closeActiveSession()
        job = scope.launch { connectionLoop(profile, currentGeneration) }
    }

    fun disconnect() {
        userDisconnect = true
        pendingHostKey?.complete(false)
        generation.incrementAndGet()
        job?.cancel()
        job = null
        closeSession(connectingSession)
        connectingSession = null
        closeActiveSession()
        _state.value = TunnelState.Idle
    }

    fun confirmHostKey(accept: Boolean) {
        rejectedHostKey = !accept
        pendingHostKey?.complete(accept)
    }

    private suspend fun connectionLoop(profile: Profile, currentGeneration: Int) {
        var attempt = 0
        var everConnected = false
        var localSession: Session? = null
        try {
            while (currentCoroutineContext().isActive && generation.get() == currentGeneration) {
                val fresh = repository.get(profile.id) ?: profile
                _state.value = TunnelState.Connecting(fresh.id, fresh.name)
                try {
                    val connected = establish(fresh)
                    localSession = connected.session
                    if (userDisconnect || generation.get() != currentGeneration) {
                        closeSession(localSession)
                        localSession = null
                        break
                    }
                    session = connected.session
                    everConnected = true
                    attempt = 0
                    _state.value = TunnelState.Connected(
                        profileId = fresh.id,
                        profileName = fresh.name,
                        localPort = connected.localPort,
                        url = localPanelUrl(connected.localPort),
                    )
                    monitor(connected.session)
                    closeSession(localSession)
                    localSession = null
                    if (userDisconnect || generation.get() != currentGeneration) break

                    val waitSeconds = reconnectDelaySeconds(attempt)
                    _state.value = TunnelState.Reconnecting(
                        profileId = fresh.id,
                        profileName = fresh.name,
                        attempt = attempt + 1,
                        seconds = waitSeconds,
                        reason = "Se perdió la conexión con el servidor.",
                    )
                    attempt++
                    delay(waitSeconds * 1000L)
                } catch (error: CancellationException) {
                    throw error
                } catch (error: Exception) {
                    // Solo tipo y mensaje de la librería SSH: nunca credenciales.
                    android.util.Log.w(
                        "TunnelManager",
                        "Fallo de conexión: ${error.javaClass.simpleName}: ${error.message}" +
                            (error.cause?.let { " (causa: ${it.javaClass.simpleName}: ${it.message})" } ?: ""),
                    )
                    closeSession(localSession)
                    localSession = null
                    if (userDisconnect || generation.get() != currentGeneration) break

                    changedHostKey?.let {
                        _state.value = it
                        return
                    }
                    if (rejectedHostKey) {
                        _state.value = TunnelState.Error(
                            fresh.id,
                            fresh.name,
                            "Conexión cancelada: no se confió en la huella del servidor.",
                        )
                        return
                    }

                    val failure = classify(error)
                    if (failure.kind == FailureKind.UNREACHABLE && everConnected) {
                        val waitSeconds = reconnectDelaySeconds(attempt)
                        _state.value = TunnelState.Reconnecting(
                            profileId = fresh.id,
                            profileName = fresh.name,
                            attempt = attempt + 1,
                            seconds = waitSeconds,
                            reason = failure.message,
                        )
                        attempt++
                        delay(waitSeconds * 1000L)
                    } else {
                        _state.value = TunnelState.Error(
                            fresh.id,
                            fresh.name,
                            spanishMessage(failure, fresh),
                        )
                        return
                    }
                }
            }
        } finally {
            closeSession(localSession)
        }
        if (userDisconnect && generation.get() == currentGeneration) {
            _state.value = TunnelState.Idle
        }
    }

    private suspend fun establish(profile: Profile): ConnectedSession =
        withContext(Dispatchers.IO) { establishBlocking(profile) }

    private fun establishBlocking(profile: Profile): ConnectedSession {
        val jsch = JSch()
        jsch.hostKeyRepository = TofuHostKeyRepository(profile)

        if (profile.authMethod == AuthMethod.PRIVATE_KEY) {
            val keyBytes = profile.privateKey?.toByteArray(Charsets.UTF_8)
                ?: throw TunnelException(FailureKind.KEY_FORMAT, "Falta la clave privada.")
            val passphrase = profile.passphrase?.toByteArray(Charsets.UTF_8)
            try {
                jsch.addIdentity("karakord-${profile.id}", keyBytes, null, passphrase)
            } catch (error: Exception) {
                throw TunnelException(
                    FailureKind.KEY_FORMAT,
                    "No se pudo leer la clave privada. Comprueba el formato y la passphrase.",
                    error,
                )
            }
        }

        val sshSession = jsch.getSession(profile.sshUser, profile.sshHost, profile.sshPort)
        sshSession.setConfig("StrictHostKeyChecking", "yes")
        sshSession.setConfig(
            "PreferredAuthentications",
            if (profile.authMethod == AuthMethod.PASSWORD) {
                "password,keyboard-interactive"
            } else {
                "publickey"
            },
        )
        sshSession.setServerAliveInterval(15_000)
        sshSession.setServerAliveCountMax(3)
        sshSession.userInfo = ProfileUserInfo(
            password = profile.sshPassword,
            passphrase = profile.passphrase,
        )
        if (profile.authMethod == AuthMethod.PASSWORD) {
            profile.sshPassword?.let { sshSession.setPassword(it.toByteArray(Charsets.UTF_8)) }
        }

        connectingSession = sshSession
        try {
            try {
                sshSession.connect(20_000)
            } catch (error: Exception) {
                throw classify(error)
            }

            try {
                val probe = sshSession.openChannel("direct-tcpip") as ChannelDirectTCPIP
                probe.setHost(profile.panelHost)
                probe.setPort(profile.panelPort)
                probe.connect(10_000)
                probe.disconnect()
            } catch (error: Exception) {
                throw TunnelException(
                    FailureKind.REMOTE_PORT,
                    "El servidor rechazó el reenvío a ${profile.panelHost}:${profile.panelPort}.",
                    error,
                )
            }

            val localPort = try {
                sshSession.setPortForwardingL("127.0.0.1", 0, profile.panelHost, profile.panelPort)
            } catch (error: Exception) {
                throw TunnelException(
                    FailureKind.REMOTE_PORT,
                    "No se pudo abrir el reenvío local al panel remoto.",
                    error,
                )
            }
            return ConnectedSession(sshSession, localPort)
        } catch (error: Exception) {
            sshSession.disconnect()
            throw error
        } finally {
            if (connectingSession === sshSession) connectingSession = null
        }
    }

    private suspend fun monitor(sshSession: Session) {
        while (currentCoroutineContext().isActive) {
            delay(2_000)
            if (!sshSession.isConnected) return
        }
    }

    private fun closeActiveSession() {
        closeSession(session)
    }

    private fun closeSession(target: Session?) {
        if (target == null) return
        if (session === target) session = null
        if (connectingSession === target) connectingSession = null
        runCatching { target.disconnect() }
    }

    private fun classify(error: Exception): TunnelException {
        if (error is TunnelException) return error
        val raw = error.message.orEmpty()
        val lower = raw.lowercase()
        val kind = when {
            lower.contains("auth fail") || lower.contains("auth cancel") ->
                FailureKind.AUTH
            lower.contains("invalid privatekey") || lower.contains("invalid key") ||
                lower.contains("passphrase is wrong") || lower.contains("failed to parse") ->
                FailureKind.KEY_FORMAT
            lower.contains("connection refused") || lower.contains("timed out") ||
                lower.contains("timeout") || lower.contains("no route to host") ||
                lower.contains("network is unreachable") || lower.contains("unknownhost") ||
                lower.contains("connection reset") || lower.contains("broken pipe") ||
                lower.contains("connection is closed") || lower.contains("connection closed") ->
                FailureKind.UNREACHABLE
            else -> FailureKind.UNKNOWN
        }
        return TunnelException(kind, raw, error)
    }

    private fun spanishMessage(failure: TunnelException, profile: Profile): String = when (failure.kind) {
        FailureKind.UNREACHABLE ->
            "No se pudo alcanzar el servidor SSH. Comprueba el host, el puerto y tu red."
        FailureKind.AUTH ->
            "Autenticación fallida. Revisa el usuario, la contraseña o la clave privada."
        FailureKind.KEY_FORMAT ->
            "No se pudo leer la clave privada. Comprueba el formato y la passphrase."
        FailureKind.REMOTE_PORT ->
            "El servidor rechazó el reenvío al panel ${profile.panelHost}:${profile.panelPort}. " +
                "Verifica que el panel escuche ahí y que la clave SSH permita ese destino."
        FailureKind.HOST_KEY_REJECTED ->
            "Conexión cancelada: no se confió en la huella del servidor."
        FailureKind.UNKNOWN ->
            "No se pudo conectar: ${failure.message.ifBlank { "error desconocido" }}"
    }

    private inner class TofuHostKeyRepository(
        private val profile: Profile,
    ) : HostKeyRepository {

        override fun check(host: String, key: ByteArray): Int {
            val actual = sha256Fingerprint(key)
            val keyType = hostKeyTypeFromBlob(key)
            val expected = profile.hostKeyFingerprint

            if (expected != null) {
                if (fingerprintsMatch(expected, actual)) return HostKeyRepository.OK
                changedHostKey = TunnelState.HostKeyChanged(
                    profileId = profile.id,
                    profileName = profile.name,
                    host = host,
                    keyType = keyType,
                    expectedFingerprint = expected,
                    actualFingerprint = actual,
                )
                return HostKeyRepository.CHANGED
            }

            val accepted = requestConfirmation(profile, host, keyType, actual)
            if (!accepted) return HostKeyRepository.NOT_INCLUDED

            return runBlocking {
                try {
                    repository.updateFingerprint(profile.id, actual, keyType)
                    _state.value = TunnelState.Connecting(profile.id, profile.name)
                    HostKeyRepository.OK
                } catch (_: Exception) {
                    rejectedHostKey = true
                    _state.value = TunnelState.Error(
                        profile.id,
                        profile.name,
                        "No se pudo guardar la huella del servidor. Inténtalo de nuevo.",
                    )
                    HostKeyRepository.NOT_INCLUDED
                }
            }
        }

        private fun requestConfirmation(
            profile: Profile,
            host: String,
            keyType: String,
            fingerprint: String,
        ): Boolean {
            val deferred = CompletableDeferred<Boolean>()
            pendingHostKey = deferred
            _state.value = TunnelState.WaitingHostKey(
                profileId = profile.id,
                profileName = profile.name,
                host = host,
                keyType = keyType,
                fingerprint = fingerprint,
            )
            val accepted = runBlocking {
                withTimeoutOrNull(HOST_KEY_TIMEOUT_MS) { deferred.await() } ?: false
            }
            pendingHostKey = null
            if (!accepted) rejectedHostKey = true
            return accepted
        }

        override fun add(hostkey: HostKey?, ui: UserInfo?) = Unit

        override fun remove(host: String?, type: String?) = Unit

        override fun remove(host: String?, type: String?, key: ByteArray?) = Unit

        override fun getKnownHostsRepositoryID(): String = "karakord-perfil"

        override fun getHostKey(): Array<HostKey> = emptyArray()

        override fun getHostKey(host: String?, type: String?): Array<HostKey> = emptyArray()
    }

    private class ProfileUserInfo(
        private val password: String?,
        private val passphrase: String?,
    ) : UserInfo {
        override fun getPassword(): String = password.orEmpty()
        override fun getPassphrase(): String = passphrase.orEmpty()
        override fun promptPassword(message: String?): Boolean = password != null
        override fun promptPassphrase(message: String?): Boolean = passphrase != null
        override fun promptYesNo(message: String?): Boolean = false
        override fun showMessage(message: String?) = Unit
    }

    private data class ConnectedSession(val session: Session, val localPort: Int)

    companion object {
        private const val HOST_KEY_TIMEOUT_MS = 5 * 60 * 1000L

        @Volatile
        private var instance: TunnelManager? = null

        fun get(context: Context): TunnelManager =
            instance ?: synchronized(this) {
                instance ?: TunnelManager(context).also { instance = it }
            }
    }
}
