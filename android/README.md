# KaraKord Android

App Android nativa (Kotlin + Jetpack Compose) para abrir el panel de KaraKord
desde el teléfono sin exponerlo a internet. La app crea un **túnel SSH** contra
el VPS, reenvía el panel a un puerto efímero en `127.0.0.1` del dispositivo y lo
muestra en un WebView endurecido. Los perfiles y sus secretos se guardan
cifrados con una clave del Android Keystore.

- Paquete: `dev.karakord.panel`
- Versión inicial: `0.1.0`
- `minSdk 26` (Android 8.0), `targetSdk 35`, `compileSdk 35`
- Un solo módulo `app`, Gradle Kotlin DSL y version catalog
- Sin analíticas, publicidad ni permisos innecesarios

## Qué hace

1. Guarda uno o varios **perfiles de servidor**: host/puerto/usuario SSH, método
   de autenticación (contraseña o clave privada con passphrase opcional), host y
   puerto remotos del panel (`127.0.0.1:8787` por defecto) y credenciales
   opcionales del login del panel.
2. Al pulsar **Conectar** abre la sesión SSH y un reenvío local
   `127.0.0.1:<puerto-libre>` → `<host-remoto>:<puerto-remoto>`.
3. En la primera conexión muestra la **huella SHA-256 de la clave del servidor**
   y exige confirmación explícita (TOFU). La guarda por perfil. Si más adelante
   cambia, bloquea la conexión y avisa de una posible suplantación.
4. Muestra el panel en un WebView que **solo puede navegar al origen local** del
   túnel. Los enlaces externos se abren en el navegador del sistema.
5. Mantiene el túnel con un **servicio en primer plano** y una notificación
   persistente con acción «Desconectar».
6. Puede rellenar el login del panel sin enviarlo, dejando el campo 2FA para que
   lo confirme la persona.
7. Permite exigir **biometría o credencial del dispositivo** al abrir la app y
   antes de conectar. Usa `FLAG_SECURE` para bloquear capturas y la vista previa
   de Recientes.
8. Soporta **descargas** del panel (CSV/JSON/backups) con el selector de
   documentos y **subida de archivos** con el selector del sistema.

## Estructura

```text
android/
├── app/src/main/java/dev/karakord/panel/
│   ├── storage/     perfiles, validación pura, cifrado Keystore, ajustes
│   ├── ssh/         túnel JSch, TOFU, huellas y espera de reconexión
│   ├── service/     servicio en primer plano y notificación
│   ├── web/         reglas de URL, WebView, descargas, autocompletado
│   ├── ui/          pantallas Compose, tema y ViewModels con StateFlow
│   ├── MainActivity.kt      bloqueo biométrico y arranque de Compose
│   └── KaraKordApplication.kt
├── app/src/main/res/        icono adaptativo, tema, network security config
├── app/src/test/            pruebas JVM de la lógica pura
└── gradle/libs.versions.toml
```

## Preparar el VPS

El túnel debe usar un **usuario SSH dedicado y sin privilegios**. No uses
`root`.

```sh
sudo useradd --create-home --shell /usr/sbin/nologin <usuario>
sudo install -d -m 700 -o <usuario> -g <usuario> /home/<usuario>/.ssh
```

Genera un par de claves ed25519 en un equipo de confianza (o usa el que ya
tengas) y copia solo la clave pública al VPS:

```sh
ssh-keygen -t ed25519 -a 100 -f ~/.ssh/karakord_android -C "karakord-android"
```

En `/home/<usuario>/.ssh/authorized_keys`, restringe la clave al reenvío del
panel:

```text
restrict,port-forwarding,permitopen="127.0.0.1:8787" ssh-ed25519 <clave-publica> karakord-android
```

- `restrict` desactiva shell interactiva, PTY, agente, X11 y forwarding en
  general.
- `port-forwarding` vuelve a permitir el reenvío de puertos.
- `permitopen` limita los destinos de `-L` al panel local del VPS.

Comprueba que el panel escucha solo en loopback:

```sh
ss -ltnp | grep 8787
```

Y que el reenvío funciona desde un equipo de confianza:

```sh
ssh -i ~/.ssh/karakord_android -p <puerto-ssh> -N \
  -L 8787:127.0.0.1:8787 <usuario>@<host>
# En otra terminal: http://127.0.0.1:8787
```

Anota la huella real del servidor para compararla en la app:

```sh
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
# SHA256:...
```

Compara ese valor **por un canal de confianza** (consola del proveedor, acceso
físico, panel del VPS), no solo por lo que muestre la primera conexión.

## Compilar en local

Requisitos: JDK 17, Android SDK con `platforms;android-35` y
`build-tools;35.0.0`.

```sh
cd android
./gradlew test
./gradlew assembleDebug
```

El APK de depuración queda en
`android/app/build/outputs/apk/debug/app-debug.apk`.

Si usas Android Studio, abre la carpeta `android/` como proyecto Gradle. El
wrapper fija Gradle `8.10.2`; las versiones de AGP, Kotlin y Compose están en
`gradle/libs.versions.toml`.

### Versiones principales

- Android Gradle Plugin `8.8.2` (compatible con Gradle 8.10.2 y compileSdk 35)
- Kotlin `2.1.21` y plugin de Compose del mismo Kotlin
- Compose BOM `2025.05.01`
- `com.github.mwiede:jsch:2.28.9` (fork mantenido de JSch) + BouncyCastle
  `bcprov-jdk18on:1.81` para ed25519, curve25519 y chacha20-poly1305
- `androidx.biometric:biometric:1.1.0`: la 1.4.0 exige compileSdk 36 y AGP
  8.9.1, fuera del toolchain fijado para esta entrega
- No se usa `androidx.security:security-crypto`: `EncryptedSharedPreferences`
  está descontinuado; el cifrado se hace directamente con Android Keystore

## Firma y workflow de release

El repositorio **no contiene ningún keystore**. Crea uno fuera del repo:

```sh
keytool -genkeypair -v \
  -keystore karakord-release.jks \
  -alias karakord \
  -keyalg RSA -keysize 4096 -validity 10000
base64 -w0 karakord-release.jks > karakord-release.jks.b64
```

Configura estos secretos en GitHub (Settings → Secrets and variables → Actions):

| Secreto | Contenido |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | contenido de `karakord-release.jks.b64` |
| `ANDROID_KEYSTORE_PASSWORD` | contraseña del keystore |
| `ANDROID_KEY_ALIAS` | alias, por ejemplo `karakord` |
| `ANDROID_KEY_PASSWORD` | contraseña de la clave |

En local puedes usar las mismas variables de entorno:

```sh
export KARAKORD_KEYSTORE_FILE=/ruta/fuera/del/repo/karakord-release.jks
export KARAKORD_KEYSTORE_PASSWORD='<contraseña>'
export KARAKORD_KEY_ALIAS='karakord'
export KARAKORD_KEY_PASSWORD='<contraseña>'
cd android && ./gradlew assembleRelease
```

Si esas variables no están definidas, el build de release **sigue funcionando**
pero firma con la clave de debug y avisa por consola. Ese APK sirve para probar,
no para distribuir.

### Workflow

`.github/workflows/android-release.yml` es **solo manual**
(`workflow_dispatch`). Entradas:

- `version_name`: texto, por ejemplo `0.1.0`; se usa para el `versionName` del
  APK y para la etiqueta `android-v<version_name>`.
- `prerelease`: booleano.

Pasos: checkout, Java 17 Temurin, Android SDK, Gradle con caché, decodificación
del keystore a `$RUNNER_TEMP` (fuera del repo), `./gradlew test assembleRelease`,
SHA-256 del APK y GitHub Release con el APK y el `.sha256`. Si no existe el
secreto del keystore, avisa y firma con debug. No imprime secretos ni usa
`pull_request_target`.

Verificación de una descarga:

```sh
sha256sum -c app-release.apk.sha256
```

## Modelo de seguridad

### Qué se guarda y cómo

- Los perfiles se guardan en `filesDir/profiles.json`, un archivo privado de la
  app.
- Contraseña SSH, clave privada, passphrase y contraseña del panel se cifran
  **por campo** con AES-256-GCM. La clave es de 256 bits, no exportable, y vive
  en el Android Keystore (`karakord_profile_secrets_v1`). El formato guardado
  es `v1:<iv>:<ciphertext>` en Base64.
- El nombre, hosts, puertos, usuarios y la huella del servidor no son secretos.
- Nunca se guardan códigos 2FA/TOTP.
- `android:allowBackup="false"`, `fullBackupContent=false` y reglas de
  extracción que excluyen todos los dominios. Los secretos no salen en copias de
  seguridad ni en transferencia entre dispositivos.
- No se escribe nada sensible en logs, `SharedPreferences` normales ni
  `local.properties`. Los ajustes (`biometric_enabled`, último perfil) no son
  secretos.
- Al borrar todos los datos se eliminan perfiles, ajustes y la clave del
  Keystore.

### TOFU (Trust On First Use)

- La huella es `SHA256:<base64 sin relleno>` calculada sobre el blob de la clave
  pública del servidor, en el mismo formato que `ssh-keygen -lf`.
- En la primera conexión se muestra el tipo de clave y la huella. Sin
  confirmación explícita no se continúa; a los 5 minutos se cancela.
- La huella aceptada se guarda en el perfil. En conexiones posteriores debe
  coincidir exactamente.
- Si cambia, la conexión se bloquea con aviso de posible suplantación. La app
  **no ofrece aceptar la nueva huella**: hay que entrar a editar el perfil y
  borrar la huella guardada, y solo después se vuelve a pedir confirmación.
- La primera conexión sigue siendo TOFU: si el primer contacto ya está
  interceptado, se confiará en una clave falsa. Verifica la huella fuera de
  banda.

### Bloqueo de la app

- Se activa por defecto si el dispositivo tiene un bloqueo seguro y la persona
  no lo desactiva en Ajustes.
- Usa `BiometricPrompt` con `BIOMETRIC_STRONG or DEVICE_CREDENTIAL`, tanto al
  abrir la app como antes de conectar.
- `FLAG_SECURE` está activo durante toda la actividad: capturas, grabación de
  pantalla y miniatura de Recientes quedan en negro.
- La clave del Keystore **no** exige autenticación en cada uso, porque el
  servicio en primer plano debe poder descifrar para reconectar. La puerta está
  en la UI, no en la clave. Un proceso comprometido con la app abierta podría
  leer los secretos en memoria.

### WebView

- `javaScriptEnabled=true` (el panel lo necesita), sin
  `addJavascriptInterface`.
- Solo se permite `http://127.0.0.1:<puerto-del-túnel>`; cualquier otra URL
  HTTP(S), `mailto:` o `tel:` se abre con un `Intent` externo. `file:`,
  `content:`, `javascript:` e `intent:` se bloquean.
- `allowFileAccess=false`, `allowContentAccess=false`,
  `allowFileAccessFromFileURLs=false`,
  `allowUniversalAccessFromFileURLs=false`, sin ventanas múltiples, sin
  contenido mixto, sin geolocalización, sin `databaseEnabled`.
- Almacenamiento DOM activado para que el panel guarde el tema. Cookies solo del
  origen local; cookies de terceros desactivadas.
- `network_security_config.xml` prohíbe tráfico en claro salvo para
  `127.0.0.1`. Como el panel real viaja dentro del túnel SSH cifrado, no hay
  HTTP en claro por la red.
- Las descargas usan `DownloadListener` + `ACTION_CREATE_DOCUMENT`, enviando la
  cookie de sesión del origen local. Las subidas usan
  `onShowFileChooser`/selector de documentos.
- El autocompletado se inyecta solo en el origen local, usa los selectores
  reales del panel (`form[data-form="login"]`), escapa los valores con
  `JSONObject.quote` y **nunca envía el formulario**; si existe el campo 2FA,
  solo lo enfoca.

### Servicio en primer plano

- Tipo `specialUse` con subtipo `ssh_tunnel` (declarado en el manifest), porque
  el túnel debe sobrevivir en segundo plano sin el límite de 6 horas de
  `dataSync`.
- Notificación persistente de importancia baja con acción «Desconectar». Al
  destruir el servicio se cierra la sesión SSH.
- `POST_NOTIFICATIONS` se pide en tiempo de ejecución en Android 13+. Si se
  deniega, el túnel funciona pero la notificación no se muestra.

### Permisos

Solo se declaran:

- `INTERNET`
- `FOREGROUND_SERVICE`
- `FOREGROUND_SERVICE_SPECIAL_USE`
- `POST_NOTIFICATIONS`
- `USE_BIOMETRIC`

Se retiran del manifest fusionado `USE_FINGERPRINT` (heredado de
`androidx.biometric`) y el permiso interno de receptores dinámicos de
`androidx.core`, porque la app no registra receptores dinámicos. En Android
8.0/8.1 (API 26–27) la huella puede no estar disponible sin `USE_FINGERPRINT`;
usa la credencial del dispositivo o Android 9+.

### Qué NO protege

- Dispositivo rooteado, comprometido o con malware/accessibility service.
- Persona que conoce el PIN del dispositivo y lo desbloquea.
- Primer contacto interceptado (MITM) antes de verificar la huella.
- VPS comprometido, configuración SSH débil o panel con autenticación débil.
- Secretos en RAM mientras la app está desbloqueada.
- Lectura visual de la pantalla por encima del hombro (FLAG_SECURE no tapa la
  pantalla física).
- Que un OEM mate el servicio en segundo plano pese a la notificación.

## Solución de problemas

| Síntoma | Qué revisar |
| --- | --- |
| «No se pudo alcanzar el servidor SSH» | Host, puerto, DNS, firewall/fail2ban y red móvil. Prueba `ssh -p <puerto> <usuario>@<host>`. |
| «Autenticación fallida» | Usuario, contraseña o clave/passphrase. Revisa `AllowUsers`, `AuthenticationMethods` y permisos de `authorized_keys` (`600`). |
| «Huella del servidor cambiada» | Verifica la huella real en el VPS por un canal de confianza. No borres la guardada salvo que confirmes un cambio legítimo de clave. |
| «El servidor rechazó el reenvío al panel» | El panel no escucha en `<host>:<puerto>`, `AllowTcpForwarding no`, o `permitopen` no coincide con `127.0.0.1:8787`. |
| El panel carga en blanco | Comprueba que el panel responde en el VPS y que el perfil apunta al host/puerto correctos. Revisa el estado del túnel. |
| Enlaces externos no abren | El dispositivo no tiene navegador o el esquema no es `http(s)`, `mailto` o `tel`. |
| No aparece la notificación | Concede `POST_NOTIFICATIONS`; revisa optimización de batería del fabricante. |
| La app se reconecta sola | Es el comportamiento esperado al caer la red: espera 1, 2, 4, 8, 16 y luego 30 s entre intentos. |
| Biometría no disponible | Configura bloqueo de pantalla seguro (PIN/patrón/contraseña) en Android. En API 26–27 puede requerir credencial del dispositivo. |
| El APK de release está firmado con debug | Faltan las variables `KARAKORD_*` o los secretos del workflow. Es solo para pruebas. |
| Error al descargar | El archivo puede requerir sesión; la app reenvía la cookie local. Comprueba espacio y el selector de documentos. |

## Verificación

Dentro de `android/`:

```sh
./gradlew --no-daemon test
./gradlew --no-daemon assembleDebug assembleRelease lint
```

- Las pruebas JVM cubren huellas SHA-256, validación de perfiles, reglas de URL
  del WebView, escapado del autocompletado, espera de reconexión y nombres de
  descarga.
- `lint` debe terminar sin errores. Los avisos de versión de dependencias y de
  `setJavaScriptEnabled` son esperados; el JavaScript es necesario para el panel
  y el origen está confinado al loopback.
- APKs: `app/build/outputs/apk/debug/app-debug.apk` y
  `app/build/outputs/apk/release/app-release.apk`.

## Limitaciones conocidas

- No se probó en un dispositivo físico ni contra un VPS real en esta entrega;
  la verificación fue compilación, lint y pruebas JVM. Quedan por probar en
  hardware: biometría real, reconexión al cambiar de Wi-Fi a datos, descargas
  con SAF, subida de archivos, notificación en Android 14/15 y comportamiento
  de WebView con el panel real.
- El panel se asume accesible en loopback del VPS. La app no expone ni publica
  el panel.
- No hay generación de claves SSH dentro de la app: se pega o importa una clave
  existente.
- No hay múltiples túneles simultáneos: un perfil conectado a la vez.
- No hay soporte de `ProxyJump`, agentes SSH ni FIDO2.
