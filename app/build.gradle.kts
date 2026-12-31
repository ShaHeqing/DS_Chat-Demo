import java.util.Properties

plugins {
    id("com.android.application")
}

val keystoreProperties = Properties().apply {
    val propsFile = rootProject.file("keystore.properties")
    if (propsFile.exists()) {
        propsFile.inputStream().use { load(it) }
    }
}

fun signingValue(propertyName: String, envName: String): String? {
    val envValue = System.getenv(envName)?.trim()
    if (!envValue.isNullOrEmpty()) return envValue
    return keystoreProperties.getProperty(propertyName)?.trim()?.takeIf { it.isNotEmpty() }
}

val releaseStoreFilePath = signingValue("storeFile", "ANDROID_KEYSTORE_PATH")
val releaseStorePassword = signingValue("storePassword", "ANDROID_KEYSTORE_PASSWORD")
val releaseKeyAlias = signingValue("keyAlias", "ANDROID_KEY_ALIAS")
val releaseKeyPassword = signingValue("keyPassword", "ANDROID_KEY_PASSWORD") ?: releaseStorePassword
val hasReleaseSigning = !releaseStoreFilePath.isNullOrBlank() &&
    !releaseStorePassword.isNullOrBlank() &&
    !releaseKeyAlias.isNullOrBlank() &&
    !releaseKeyPassword.isNullOrBlank()

android {
    namespace = "io.github.shaheqing.chatdemo"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.shaheqing.chatdemo"
        minSdk = 24
        targetSdk = 35
        versionCode = 15
        versionName = "2.0.1"
    }

    signingConfigs {
        create("release") {
            if (hasReleaseSigning) {
                storeFile = rootProject.file(releaseStoreFilePath!!)
                storePassword = releaseStorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            // Release builds are never debuggable and never fall back to the debug key.
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    // WebViewAssetLoader: serves app assets over a virtual https:// origin
    implementation("androidx.webkit:webkit:1.12.1")
    // ViewCompat / WindowInsetsCompat for edge-to-edge layout on Android 15+
    implementation("androidx.core:core:1.13.1")
    // Keeps the system splash on screen until the web content has painted
    implementation("androidx.core:core-splashscreen:1.0.1")
}

// Package the root wrapper LICENSE and verbatim THIRD_PARTY_NOTICES into a raw resource
// (referenced from AndroidManifest meta-data so resource shrinking keeps it).
val thirdPartyNoticesResRoot = layout.buildDirectory.dir("generated/thirdPartyNotices/res")
val thirdPartyNoticesOut = thirdPartyNoticesResRoot.map {
    it.file("raw/third_party_notices.txt")
}

val generateThirdPartyNotices = tasks.register("generateThirdPartyNotices") {
    val licenseFile = rootProject.file("LICENSE")
    val noticesFile = rootProject.file("THIRD_PARTY_NOTICES")
    inputs.files(licenseFile, noticesFile)
    outputs.file(thirdPartyNoticesOut)

    doLast {
        val out = thirdPartyNoticesOut.get().asFile
        out.parentFile.mkdirs()
        val combined = buildString {
            append(licenseFile.readText(Charsets.UTF_8).trimEnd())
            append("\n\n\n")
            append(noticesFile.readText(Charsets.UTF_8).trimEnd())
            append('\n')
        }
        out.writeText(combined, Charsets.UTF_8)
    }
}

android.sourceSets.getByName("main").res.srcDir(thirdPartyNoticesResRoot)
tasks.named("preBuild") {
    dependsOn(generateThirdPartyNotices)
}

gradle.taskGraph.whenReady {
    val releaseTasks = setOf(":app:assembleRelease", ":app:packageRelease", ":app:bundleRelease")
    if (allTasks.any { it.path in releaseTasks }) {
        if (!hasReleaseSigning) {
            throw GradleException(
                "Release signing config is required. Provide ANDROID_KEYSTORE_PATH, " +
                    "ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS (and optional ANDROID_KEY_PASSWORD), " +
                    "or create the gitignored keystore.properties (see keystore.properties.example)."
            )
        }
        val ksFile = rootProject.file(releaseStoreFilePath!!)
        if (!ksFile.isFile) {
            throw GradleException("Release keystore file does not exist: ${ksFile.absolutePath}")
        }
    }
}
