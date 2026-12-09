package dev.karakord.panel.ssh

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FingerprintTest {

    private val hello = "hello".toByteArray(Charsets.UTF_8)

    @Test
    fun `genera la huella SHA-256 en formato OpenSSH`() {
        assertEquals(
            "SHA256:LPJNul+wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ",
            sha256Fingerprint(hello),
        )
    }

    @Test
    fun `valida huellas OpenSSH reales`() {
        assertTrue(isValidSha256Fingerprint(sha256Fingerprint(hello)))
        assertTrue(isValidSha256Fingerprint(sha256Fingerprint(byteArrayOf(1, 2, 3))))
    }

    @Test
    fun `rechaza huellas mal formadas`() {
        assertFalse(isValidSha256Fingerprint(""))
        assertFalse(isValidSha256Fingerprint("SHA256:"))
        assertFalse(isValidSha256Fingerprint("MD5:aa:bb:cc"))
        assertFalse(isValidSha256Fingerprint("SHA256:no-es-base64!"))
        assertFalse(isValidSha256Fingerprint("SHA256:AAAA"))
    }

    @Test
    fun `compara huellas sin aceptar prefijos distintos`() {
        val actual = sha256Fingerprint(hello)
        assertTrue(fingerprintsMatch(actual, actual))
        assertFalse(fingerprintsMatch(actual, sha256Fingerprint("adios".toByteArray())))
    }

    @Test
    fun `extrae el tipo de clave del blob SSH`() {
        val type = "ssh-ed25519".toByteArray(Charsets.UTF_8)
        val blob = byteArrayOf(
            (type.size ushr 24).toByte(),
            (type.size ushr 16).toByte(),
            (type.size ushr 8).toByte(),
            type.size.toByte(),
        ) + type
        assertEquals("ssh-ed25519", hostKeyTypeFromBlob(blob))
    }

    @Test
    fun `blob inválido devuelve tipo desconocido`() {
        assertEquals("desconocido", hostKeyTypeFromBlob(byteArrayOf(1)))
        assertEquals("desconocido", hostKeyTypeFromBlob(byteArrayOf(0, 0, 0, 9, 1)))
    }
}
