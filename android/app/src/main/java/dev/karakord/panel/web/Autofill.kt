package dev.karakord.panel.web

import org.json.JSONObject

/**
 * Genera el JavaScript que rellena el formulario de login del panel. Los
 * valores se escapan con [JSONObject.quote] y NUNCA se envía el formulario:
 * si existe el campo 2FA, solo se enfoca para que la persona lo complete.
 *
 * La SPA del panel renderiza el login después de cargar, así que el script
 * sondea el DOM durante un máximo de 15 segundos.
 */
fun buildAutofillScript(username: String, password: String, hasOtpField: Boolean): String {
    val quotedUser = JSONObject.quote(username)
    val quotedPassword = JSONObject.quote(password)
    val focusSelector = if (hasOtpField) "input[name=\"code\"]" else "input[name=\"password\"]"
    return """
        (function () {
          var usuario = $quotedUser;
          var clave = $quotedPassword;
          var limite = Date.now() + 15000;
          var temporizador = setInterval(function () {
            try {
              var formulario = document.querySelector('form[data-form="login"]');
              if (!formulario) {
                if (Date.now() > limite) clearInterval(temporizador);
                return;
              }
              var campoUsuario = formulario.querySelector('input[name="username"]');
              var campoClave = formulario.querySelector('input[name="password"]');
              if (!campoUsuario || !campoClave) {
                if (Date.now() > limite) clearInterval(temporizador);
                return;
              }
              campoUsuario.value = usuario;
              campoUsuario.dispatchEvent(new Event('input', { bubbles: true }));
              campoClave.value = clave;
              campoClave.dispatchEvent(new Event('input', { bubbles: true }));
              var foco = formulario.querySelector('$focusSelector');
              if (foco && typeof foco.focus === 'function') foco.focus();
              clearInterval(temporizador);
            } catch (e) {
              clearInterval(temporizador);
            }
          }, 400);
        })();
    """.trimIndent()
}
