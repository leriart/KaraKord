package dev.karakord.panel.ssh

sealed interface TunnelState {
    data object Idle : TunnelState

    data class Connecting(
        val profileId: String,
        val profileName: String,
    ) : TunnelState

    data class WaitingHostKey(
        val profileId: String,
        val profileName: String,
        val host: String,
        val keyType: String,
        val fingerprint: String,
    ) : TunnelState

    data class Connected(
        val profileId: String,
        val profileName: String,
        val localPort: Int,
        val url: String,
    ) : TunnelState

    data class Reconnecting(
        val profileId: String,
        val profileName: String,
        val attempt: Int,
        val seconds: Int,
        val reason: String,
    ) : TunnelState

    data class HostKeyChanged(
        val profileId: String,
        val profileName: String,
        val host: String,
        val keyType: String,
        val expectedFingerprint: String,
        val actualFingerprint: String,
    ) : TunnelState

    data class Error(
        val profileId: String?,
        val profileName: String?,
        val message: String,
    ) : TunnelState
}
