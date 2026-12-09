package dev.karakord.panel.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DownloadFileNameTest {

    @Test
    fun `usa el nombre del Content-Disposition`() {
        assertEquals(
            "memoria-2026.json",
            downloadFileName(
                contentDisposition = "attachment; filename=\"memoria-2026.json\"",
                url = "http://127.0.0.1:1/api/export",
                mimeType = "application/json",
            ),
        )
    }

    @Test
    fun `soporta filename extendido`() {
        assertEquals(
            "respaldo kara.db",
            downloadFileName(
                contentDisposition = "attachment; filename*=UTF-8''respaldo%20kara.db",
                url = "http://127.0.0.1:1/x",
                mimeType = null,
            ),
        )
    }

    @Test
    fun `elimina rutas para evitar traversal`() {
        val name = downloadFileName(
            contentDisposition = "attachment; filename=\"../../secreto.txt\"",
            url = "http://127.0.0.1:1/x",
            mimeType = "text/plain",
        )
        assertFalse(name.contains("/"))
        assertFalse(name.contains("\\"))
        assertEquals("secreto.txt", name)
    }

    @Test
    fun `cae al nombre de la URL o a un valor por tipo`() {
        assertEquals(
            "export.csv",
            downloadFileName(null, "http://127.0.0.1:1/api/export.csv", "text/csv"),
        )
        assertEquals(
            "karakord-export.json",
            downloadFileName(null, "http://127.0.0.1:1/", "application/json"),
        )
        assertTrue(
            downloadFileName(null, "http://127.0.0.1:1/", null).startsWith("karakord-"),
        )
    }
}
