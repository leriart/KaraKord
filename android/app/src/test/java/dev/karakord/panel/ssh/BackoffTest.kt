package dev.karakord.panel.ssh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BackoffTest {

    @Test
    fun `la espera crece de forma exponencial y se corta a 30 segundos`() {
        assertEquals(1, reconnectDelaySeconds(-3))
        assertEquals(1, reconnectDelaySeconds(0))
        assertEquals(2, reconnectDelaySeconds(1))
        assertEquals(4, reconnectDelaySeconds(2))
        assertEquals(8, reconnectDelaySeconds(3))
        assertEquals(16, reconnectDelaySeconds(4))
        assertEquals(30, reconnectDelaySeconds(5))
        assertEquals(30, reconnectDelaySeconds(10))
        assertEquals(30, reconnectDelaySeconds(100))
    }

    @Test
    fun `la espera nunca disminuye al aumentar los intentos`() {
        var previous = 0
        for (attempt in 0..40) {
            val current = reconnectDelaySeconds(attempt)
            assertTrue("intento $attempt", current >= previous)
            previous = current
        }
    }
}
