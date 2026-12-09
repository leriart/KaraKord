package dev.karakord.panel.web

import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AutofillScriptTest {

    @Test
    fun `escapa comillas barras y saltos de línea`() {
        val username = "usuario\"con\\comillas"
        val password = "clave\ncon'comillas\ny salto"
        val script = buildAutofillScript(username, password, hasOtpField = true)

        assertTrue(script.contains(JSONObject.quote(username)))
        assertTrue(script.contains(JSONObject.quote(password)))
        assertFalse(script.contains(username))
        assertFalse(script.contains(password))
    }

    @Test
    fun `usa los selectores reales del panel y no envía el formulario`() {
        val script = buildAutofillScript("owner", "secreto", hasOtpField = true)
        assertTrue(script.contains("form[data-form=\"login\"]"))
        assertTrue(script.contains("input[name=\"username\"]"))
        assertTrue(script.contains("input[name=\"password\"]"))
        assertTrue(script.contains("input[name=\"code\"]"))
        assertFalse(script.contains("submit("))
        assertFalse(script.contains("requestSubmit"))
        assertFalse(script.contains("form.submit"))
    }

    @Test
    fun `sin campo 2FA enfoca la contraseña`() {
        val script = buildAutofillScript("owner", "secreto", hasOtpField = false)
        assertTrue(script.contains("input[name=\"password\"]"))
        assertFalse(script.contains("input[name=\"code\"]"))
    }

    @Test
    fun `mantiene los valores dentro de una cadena JSON`() {
        val value = "</script><img src=x>"
        val script = buildAutofillScript(value, "x", hasOtpField = true)
        // evaluateJavascript no interpreta HTML; lo importante es que el valor
        // viaje como una cadena JSON entre comillas, no como código.
        assertTrue(script.contains(JSONObject.quote(value)))
        assertFalse(script.contains("var usuario = $value;"))
    }
}
