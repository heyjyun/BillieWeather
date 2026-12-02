import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.billieweather.speech"
    compileSdk = 36

    defaultConfig {
        // SpeechRecognizer.isOnDeviceRecognitionAvailable()/createOnDeviceSpeechRecognizer() need
        // API 31; Tauri 2 apps default to minSdk 24, so capability() reports false below that.
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

dependencies {
    implementation(project(":tauri-android"))
}
