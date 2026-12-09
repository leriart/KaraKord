package dev.karakord.panel.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UrlPolicyTest {

    @Test
    fun `solo permite el origen local exacto`() {
        assertTrue(isAllowedPanelUrl("http://127.0.0.1:43210/", 43210))
        assertTrue(isAllowedPanelUrl("http://127.0.0.1:43210/login?x=1#frag", 43210))
        assertTrue(isAllowedPanelUrl("http://127.0.0.1:43210", 43210))
        assertTrue(isAllowedPanelUrl("about:blank", 43210))
    }

    @Test
    fun `rechaza otros hosts esquemas y puertos`() {
        assertFalse(isAllowedPanelUrl("http://127.0.0.1:43211/", 43210))
        assertFalse(isAllowedPanelUrl("https://127.0.0.1:43210/", 43210))
        assertFalse(isAllowedPanelUrl("http://localhost:43210/", 43210))
        assertFalse(isAllowedPanelUrl("http://evil.example:43210/", 43210))
        assertFalse(isAllowedPanelUrl("http://127.0.0.1:43210@evil.example/", 43210))
        assertFalse(isAllowedPanelUrl("http://[::1]:43210/", 43210))
        assertFalse(isAllowedPanelUrl("http://127.0.0.1:43210.evil.example/", 43210))
        assertFalse(isAllowedPanelUrl("file:///data/local/tmp/x", 43210))
        assertFalse(isAllowedPanelUrl("javascript:alert(1)", 43210))
        assertFalse(isAllowedPanelUrl("", 43210))
    }

    @Test
    fun `las URLs externas se abren fuera y los esquemas peligrosos se bloquean`() {
        assertEquals(
            NavigationDecision.ALLOW,
            navigationDecision("http://127.0.0.1:5555/panel", 5555),
        )
        assertEquals(
            NavigationDecision.EXTERNAL,
            navigationDecision("https://ejemplo.com/ayuda", 5555),
        )
        assertEquals(
            NavigationDecision.EXTERNAL,
            navigationDecision("mailto:soporte@example.com", 5555),
        )
        assertEquals(
            NavigationDecision.EXTERNAL,
            navigationDecision("tel:+34000000000", 5555),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            navigationDecision("javascript:alert(1)", 5555),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            navigationDecision("file:///etc/passwd", 5555),
        )
        assertEquals(
            NavigationDecision.BLOCK,
            navigationDecision("intent://evil/#Intent;end", 5555),
        )
    }
}
