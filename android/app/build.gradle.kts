import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// One version for everything: that of the program on the computer.
val version = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(rootDir.resolve("../package.json").readText())!!.groupValues[1]
val numbers = version.split(".").map { it.takeWhile(Char::isDigit).toInt() }

// The key that every version is signed with is not in the repository. Without it a debug version is built.
val keyFile = providers.environmentVariable("CODING_ANDROID_KEYS").getOrElse("${System.getProperty("user.home")}/.config/coding-release/android.properties").let(::File)
val signing = if (keyFile.exists()) Properties().apply { keyFile.inputStream().use { load(it) } } else null

android {
    namespace = "io.github.aes_gcm.coding"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    defaultConfig {
        applicationId = "io.github.aes_gcm.coding"
        minSdk = 31
        targetSdk = 37
        versionName = version
        ndk { abiFilters += "arm64-v8a" }
        versionCode = numbers[0] * 10000 + numbers[1] * 100 + numbers[2]
    }
    signingConfigs {
        if (signing != null) create("ours") {
            storeFile = keyFile.resolveSibling(signing.getProperty("file"))
            storePassword = signing.getProperty("password")
            keyAlias = signing.getProperty("alias")
            keyPassword = signing.getProperty("password")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro")
            if (signing != null) signingConfig = signingConfigs.getByName("ours")
        }
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    androidResources { localeFilters += "en" }
    packaging { resources.excludes += setOf("META-INF/*.version", "META-INF/**/LICENSE*", "META-INF/versions/**", "kotlin/**", "DebugProbesKt.bin", "org/bouncycastle/**") }
    testOptions { unitTests.isReturnDefaultValues = true }
    // llama.cpp, from android/engine.sh. Unpacked on the phone, as it looks for its parts by itself.
    sourceSets.getByName("main").jniLibs.directories.add("../Engine/lib")
    packaging.jniLibs.useLegacyPackaging = true
    sourceSets.getByName("test").resources.directories.add("../../test/fixtures")
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.core:core-ktx:1.20.0")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.11.1")
    implementation("androidx.navigation3:navigation3-ui:1.2.2")
    implementation("androidx.camera:camera-camera2:1.7.0")
    implementation("androidx.camera:camera-lifecycle:1.7.0")
    implementation("androidx.camera:camera-view:1.7.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
    // Reads the code of a computer in a picture of the camera; no services of Google.
    implementation("com.google.zxing:core:3.6.0")
    // Steps, sleep and the like, on every version of Android that has Health Connect.
    implementation("androidx.health.connect:connect-client:1.1.0")
    // Only its X25519: Android has one of its own from version 13 on.
    implementation("org.bouncycastle:bcprov-jdk18on:1.87")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.11.0")
}
