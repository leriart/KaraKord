package dev.karakord.panel.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import dev.karakord.panel.MainActivity
import dev.karakord.panel.R
import dev.karakord.panel.storage.ProfileRepository
import dev.karakord.panel.ssh.TunnelManager
import dev.karakord.panel.ssh.TunnelState
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Servicio en primer plano que mantiene vivo el túnel SSH y muestra una
 * notificación permanente con acción para desconectar.
 */
class TunnelService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private lateinit var manager: TunnelManager
    private var currentProfileId: String? = null
    private var sawActive = false

    override fun onCreate() {
        super.onCreate()
        // Android exige startForeground en los primeros 5 s tras
        // startForegroundService. Se hace aquí, antes de tocar el Keystore o
        // el perfil, que pueden tardar y provocar ForegroundServiceDidNotStartInTime.
        createNotificationChannel()
        startInForeground(null)
        manager = TunnelManager.get(this)
        scope.launch {
            manager.state.collect { state -> onTunnelState(state) }
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CONNECT -> {
                currentProfileId = intent.getStringExtra(EXTRA_PROFILE_ID)
                startInForeground(null)
                val id = currentProfileId
                if (id == null) {
                    stopSelf()
                } else {
                    scope.launch {
                        val profile = ProfileRepository.get(this@TunnelService).get(id)
                        if (profile == null) {
                            stopSelf()
                        } else {
                            manager.connect(profile)
                        }
                    }
                }
            }
            ACTION_DISCONNECT -> {
                manager.disconnect()
                stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        val state = manager.state.value
        val stillActive = state is TunnelState.Connecting ||
            state is TunnelState.WaitingHostKey ||
            state is TunnelState.Connected ||
            state is TunnelState.Reconnecting
        if (stillActive) manager.disconnect()
        scope.cancel()
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }

    private fun onTunnelState(state: TunnelState) {
        android.util.Log.i("TunnelService", "Estado del túnel: ${state::class.simpleName}")
        updateNotification(state)
        val active = state is TunnelState.Connecting ||
            state is TunnelState.WaitingHostKey ||
            state is TunnelState.Connected ||
            state is TunnelState.Reconnecting
        if (active) {
            sawActive = true
            return
        }
        // El primer valor que llega es el estado previo (Idle o un error
        // antiguo). Solo se detiene el servicio cuando el túnel de ESTA
        // conexión ya estuvo activo y terminó; si no, se cerraría antes de
        // empezar a conectar.
        if (sawActive) stopSelf()
    }

    /** startForeground tolerante: un fallo de notificación no debe tumbar el túnel. */
    private fun startInForeground(state: TunnelState?) {
        runCatching {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                buildNotification(state),
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MANIFEST
                } else {
                    0
                },
            )
        }.onFailure { error ->
            android.util.Log.w("TunnelService", "No se pudo iniciar en primer plano", error)
            stopSelf()
        }
    }

    private fun updateNotification(state: TunnelState) {
        if (state is TunnelState.Idle) return
        val canNotify = Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        if (!canNotify) return
        val manager = getSystemService(NotificationManager::class.java) ?: return
        manager.notify(NOTIFICATION_ID, buildNotification(state))
    }

    private fun buildNotification(state: TunnelState?): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val disconnectIntent = PendingIntent.getService(
            this,
            1,
            Intent(this, TunnelService::class.java).setAction(ACTION_DISCONNECT),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val (title, text) = when (state) {
            null -> "KaraKord" to "Preparando el túnel SSH…"
            is TunnelState.Connecting ->
                "KaraKord" to "Conectando con ${state.profileName}…"
            is TunnelState.WaitingHostKey ->
                "KaraKord" to "Confirma la huella del servidor para continuar."
            is TunnelState.Connected ->
                state.profileName to "Panel local en 127.0.0.1:${state.localPort}"
            is TunnelState.Reconnecting ->
                state.profileName to "Reconectando (intento ${state.attempt}) en ${state.seconds} s…"
            is TunnelState.HostKeyChanged ->
                "Conexión bloqueada" to "La huella del servidor cambió. Revisa el perfil."
            is TunnelState.Error ->
                "KaraKord" to (state.message.take(160))
            is TunnelState.Idle -> "KaraKord" to "Desconectado"
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(openIntent)
            .addAction(
                R.drawable.ic_notification,
                getString(R.string.notification_disconnect),
                disconnectIntent,
            )
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun createNotificationChannel() {
        val channel = NotificationChannel(
            CHANNEL_ID,
            getString(R.string.notification_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = getString(R.string.notification_channel_description)
            setShowBadge(false)
        }
        getSystemService(NotificationManager::class.java)?.createNotificationChannel(channel)
    }

    companion object {
        private const val CHANNEL_ID = "karakord_tunnel"
        private const val NOTIFICATION_ID = 7
        private const val ACTION_CONNECT = "dev.karakord.panel.action.CONNECT"
        private const val ACTION_DISCONNECT = "dev.karakord.panel.action.DISCONNECT"
        private const val EXTRA_PROFILE_ID = "profile_id"

        fun start(context: Context, profileId: String) {
            val intent = Intent(context, TunnelService::class.java)
                .setAction(ACTION_CONNECT)
                .putExtra(EXTRA_PROFILE_ID, profileId)
            ContextCompat.startForegroundService(context, intent)
        }

        fun disconnect(context: Context) {
            val intent = Intent(context, TunnelService::class.java)
                .setAction(ACTION_DISCONNECT)
            runCatching { context.startService(intent) }
        }
    }
}
