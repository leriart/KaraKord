package dev.karakord.panel.ssh

import kotlin.math.pow
import kotlin.math.roundToLong

/**
 * Espera creciente entre reintentos: 1, 2, 4, 8, 16, 30, 30… segundos.
 * La función es pura para poder probarla sin red ni Android.
 */
fun reconnectDelaySeconds(attempt: Int): Int {
    if (attempt <= 0) return 1
    val exponential = 2.0.pow(attempt.toDouble()).roundToLong()
    return exponential.coerceAtMost(30L).toInt()
}
