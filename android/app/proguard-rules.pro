# JSch usa reflexión para cargar implementaciones de algoritmos SSH.
-keep class com.jcraft.jsch.** { *; }
-keep interface com.jcraft.jsch.** { *; }

# BouncyCastle se usa desde JSch mediante sus APIs ligeras; conservamos las
# implementaciones que JSch selecciona en tiempo de ejecución.
-keep class org.bouncycastle.** { *; }
-dontwarn org.bouncycastle.**
-dontwarn com.jcraft.jsch.**

# Metadatos que JSch y BouncyCastle consultan dinámicamente.
-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*

# El jar multi-release de JSch incluye clases para JDK modernos que no se usan
# en Android, pero que R8 intenta inspeccionar.
-dontwarn java.lang.management.**
-dontwarn javax.naming.**
-dontwarn javax.security.auth.**
-dontwarn java.awt.**
