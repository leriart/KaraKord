package dev.karakord.panel.storage

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ProfileValidationTest {

    private fun validDraft() = ProfileDraft(
        name = "VPS de casa",
        sshHost = "vps.example.com",
        sshPort = "2222",
        sshUser = "karakord-tunnel",
        authMethod = AuthMethod.PASSWORD,
        sshPassword = "secreto",
        panelHost = "127.0.0.1",
        panelPort = "8787",
    )

    @Test
    fun `un perfil completo es válido`() {
        assertTrue(ProfileValidation.validate(validDraft()).isEmpty())
    }

    @Test
    fun `exige nombre host usuario y contraseña`() {
        val issues = ProfileValidation.validate(
            ProfileDraft(sshPassword = "", sshUser = "", sshHost = "", name = ""),
        )
        val fields = issues.map { it.field }.toSet()
        assertTrue(fields.contains(ProfileField.NAME))
        assertTrue(fields.contains(ProfileField.SSH_HOST))
        assertTrue(fields.contains(ProfileField.SSH_USER))
        assertTrue(fields.contains(ProfileField.SSH_PASSWORD))
    }

    @Test
    fun `rechaza hosts con esquema espacios o barras`() {
        assertTrue(ProfileValidation.validateHost("") != null)
        assertTrue(ProfileValidation.validateHost("https://vps.example.com") != null)
        assertTrue(ProfileValidation.validateHost("vps con espacio") != null)
        assertTrue(ProfileValidation.validateHost("usuario@host") != null)
        assertNull(ProfileValidation.validateHost("vps.example.com"))
        assertNull(ProfileValidation.validateHost("203.0.113.10"))
        assertNull(ProfileValidation.validateHost("::1"))
    }

    @Test
    fun `los puertos deben estar entre 1 y 65535`() {
        assertNull(ProfileValidation.validatePort("22"))
        assertNull(ProfileValidation.validatePort(" 65535 "))
        assertTrue(ProfileValidation.validatePort("0") != null)
        assertTrue(ProfileValidation.validatePort("65536") != null)
        assertTrue(ProfileValidation.validatePort("abc") != null)
        assertTrue(ProfileValidation.validatePort("") != null)
    }

    @Test
    fun `con clave privada no se exige contraseña SSH pero sí la clave`() {
        val withoutKey = validDraft().copy(
            authMethod = AuthMethod.PRIVATE_KEY,
            sshPassword = "",
            privateKey = "",
        )
        assertTrue(
            ProfileValidation.validate(withoutKey).any { it.field == ProfileField.PRIVATE_KEY },
        )
        assertTrue(
            ProfileValidation.validate(withoutKey).none { it.field == ProfileField.SSH_PASSWORD },
        )

        val withKey = withoutKey.copy(privateKey = "-----BEGIN OPENSSH " + "PRIVATE KEY-----")
        assertTrue(ProfileValidation.validate(withKey).isEmpty())
    }

    @Test
    fun `convierte el borrador en perfil limpiando espacios y secretos vacíos`() {
        val profile = ProfileValidation.toProfile(
            validDraft().copy(
                name = "  Casa  ",
                sshHost = "  vps.example.com ",
                panelUser = "  ",
                panelPassword = "",
                passphrase = "",
            ),
        )
        assertEquals("Casa", profile.name)
        assertEquals("vps.example.com", profile.sshHost)
        assertEquals(2222, profile.sshPort)
        assertEquals(8787, profile.panelPort)
        assertNull(profile.panelUser)
        assertNull(profile.panelPassword)
        assertEquals("secreto", profile.sshPassword)
    }

    @Test
    fun `conserva exactamente la contraseña al convertir`() {
        val profile = ProfileValidation.toProfile(
            validDraft().copy(sshPassword = " con espacios "),
        )
        assertEquals(" con espacios ", profile.sshPassword)
    }
}
