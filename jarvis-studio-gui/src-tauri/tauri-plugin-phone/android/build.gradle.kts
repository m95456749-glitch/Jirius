plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.kapt")
}

// The built-in Persian voice (scripts/fetch-tts-fa.mjs) is optional: the engine is a 38 MB AAR and
// the voice is an asset. When they are absent — a plain checkout, or a build that skipped the fetch
// — the plugin compiles exactly as before and speaks with the phone's own TextToSpeech engine;
// PhonePlugin's reflection lookup simply finds no EmbeddedTts class.
val sherpaAar = file("libs/sherpa-onnx.aar")
val embeddedVoice = file("src/embedded/assets")
val hasBuiltInVoice = sherpaAar.exists() && embeddedVoice.isDirectory

android {
    namespace = "com.jarvis.phone"
    compileSdk = 34
    defaultConfig {
        minSdk = 24
        consumerProguardFiles("proguard-rules.pro")
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }
    testOptions {
        // Robolectric unit tests need the Android resources on the host JVM (test scope only).
        unitTests.isIncludeAndroidResources = true
    }
    sourceSets {
        getByName("main") {
            if (hasBuiltInVoice) {
                // EmbeddedTts/TtsFiles/TtsText import the sherpa-onnx classes, so they are compiled
                // only together with the engine AAR.
                java.srcDir("src/embedded/java")
                assets.srcDir(embeddedVoice)
            }
        }
    }
    packaging {
        jniLibs {
            // Compressed in the APK: the download is what costs the user, not the one-time
            // extraction at install.
            useLegacyPackaging = true
            if (sherpaAar.exists()) {
                // Only the 64-bit ARM engine is shipped (every phone from the last years;
                // the other ABIs would add ~24 MB each).
                excludes.add("lib/armeabi-v7a/**")
                excludes.add("lib/x86/**")
                excludes.add("lib/x86_64/**")
            }
        }
    }
    buildTypes {
        getByName("release") {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
    kotlinOptions {
        jvmTarget = "1.8"
    }
}

tasks.withType<org.gradle.api.tasks.testing.Test>().configureEach {
    testLogging {
        events("passed", "skipped", "failed", "standardOut", "standardError")
        showStandardStreams = true
        showStackTraces = true
        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
    }
}

dependencies {
    // Constrained Persian keyword decoding alongside openWakeWord, same PCM source.
    implementation("com.alphacephei:vosk-android:0.3.75@aar")
    implementation("net.java.dev.jna:jna:5.18.1@aar")
    // Explicit gesture-camera sessions; versions are pinned for reproducible APKs.
    implementation("androidx.camera:camera-camera2:1.3.4")
    implementation("androidx.camera:camera-lifecycle:1.3.4")
    implementation("androidx.camera:camera-view:1.3.4")
    implementation("androidx.lifecycle:lifecycle-service:2.8.7")
    implementation("com.google.mediapipe:tasks-vision:1.0.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
    implementation("androidx.room:room-runtime:2.6.1")
    implementation("androidx.room:room-ktx:2.6.1")
    kapt("androidx.room:room-compiler:2.6.1")
    implementation("androidx.work:work-runtime-ktx:2.9.0")
    // Same openWakeWord family the desktop Python backend uses (hey_jarvis.onnx in assets).
    implementation("xyz.rementia:openwakeword:0.1.5")
    // openwakeword pins onnxruntime 1.18.0, whose .so files are 4 KB-aligned; devices
    // with 16 KB memory pages (Android 15+) flag them. Force a 16 KB-compliant build.
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.22.0")
    // SAF tree navigation for the user-granted read-only folder (read_file/list_directory).
    implementation("androidx.documentfile:documentfile:1.0.1")
    // Network-ADB client for controlling the user's Android TV (TvAdb.kt). Hand-rolling
    // the ADB wire protocol + RSA auth is the alternative.
    implementation("dev.mobile:dadb:2.0.0")
    // Provides app.tauri.plugin.* (Plugin/Invoke/JSObject) + the annotations. Tauri
    // wires the :tauri-android project into the app's Gradle build during init.
    implementation(project(":tauri-android"))
    // The built-in Persian voice's engine — only when scripts/fetch-tts-fa.mjs has run.
    if (hasBuiltInVoice) {
        implementation(files(sherpaAar))
    }
    testImplementation("junit:junit:4.13.2")
    // android.jar's org.json is a stub on the JVM; the operator core parses JSON.
    testImplementation("org.json:json:20240303")
    // Host-JVM Robolectric runtime for the native lifecycle tests (same version the validation CI init script used).
    testImplementation("org.robolectric:robolectric:4.13")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test:core:1.6.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.room:room-testing:2.6.1")
}

// Known calibration characterization tests (handoff section 5.8). They characterize the calibration
// limit; they are NOT a production decision and must not be changed (no @Ignore, no logic or timeout
// edits) to pass. They are excluded from the release APK gate ONLY when the project property
// -PexcludeKnownCalibrationIssues is set (build-apk.yml gate step). Without the property (local
// development), every test runs. Returning them to the gate requires a production calibration decision.
val knownCalibrationCharacterizationTests = listOf(
    "com.jarvis.phone.NativeCalibrationMatrixTest.continuousSpeechFromFirstSampleIsClipped",
    "com.jarvis.phone.NativeCalibrationMatrixTest.continuousSpeechWithOneQuietGapIsClipped",
    "com.jarvis.phone.NativeCalibrationMatrixTest.continuousSpeechWithTwoQuietGapsIsClipped",
    "com.jarvis.phone.NativeFollowUpLifecycleTest.followUpSpeechAfterTtsEndIsClippedWithOnsetAt0_100_500ms",
)
tasks.withType<Test>().configureEach {
    if (project.hasProperty("excludeKnownCalibrationIssues")) {
        filter {
            knownCalibrationCharacterizationTests.forEach { excludeTestsMatching(it) }
        }
    }
}
