import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 34
    namespace = "com.arvo.app"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "com.arvo.app"
        minSdk = 24
        targetSdk = 34
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "3020109").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "3.2.78")
        // Fail closed on stale generated properties instead of silently shipping a downgrade.
        require(versionCode == 3020109 && versionName == "3.2.78") {
            "Android version differs from combined candidate 3.2.78 (3020109); regenerate Tauri properties"
        }
    }
    // Intentionally PUBLIC community-build key, versioned so clean CI runners and
    // local debug/release builds share an identity. Not a production trust boundary.
    // Never use ~/.android/debug.keystore or machine-specific signing overrides.
    val stableKeystore = rootProject.file("signing/nex-stable-debug.keystore")
    require(stableKeystore.isFile) { "Versioned NEX signing key is missing; refusing a different signing identity" }
    signingConfigs {
        create("release") {
            storeFile = stableKeystore
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
            storeType = "JKS"
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
        getByName("debug") {
            storeFile = stableKeystore
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
            storeType = "JKS"
            enableV1Signing = true
            enableV2Signing = true
            enableV3Signing = true
        }
    }
    buildTypes {
        getByName("debug") {
            signingConfig = signingConfigs.getByName("debug")
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            // Remote-PC pairing connects to the desktop over plain ws:// inside the
            // Tailscale WireGuard tunnel (no TLS cert is provisioned — WireGuard is
            // the confidentiality layer, the ECDSA device handshake is the auth
            // layer). With cleartext forbidden (the defaultConfig default), Chromium
            // in the release WebView blocks that ws:// before it opens, so the phone
            // sits on "offline" forever. Debug already permits it; release must too.
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isMinifyEnabled = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
            signingConfig = signingConfigs.getByName("release")
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
    // MediaPlayer.openRawResourceFd needs an uncompressed resource. This is set
    // before AAPT/signing; delivery never recompresses or modifies signed APKs.
    androidResources {
        noCompress += "wav"
    }
    // The application module controls final APK compression, not library modules.
    // Extract native libraries at install so download bytes remain DEFLATE-compressed.
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

// Repositories are inherited from root allprojects: google(), then mavenCentral().
// Keep a single repository policy rather than adding duplicate/mirror endpoints here.
dependencies {
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("com.google.android.material:material:1.12.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = "tauri.build.gradle.kts")
