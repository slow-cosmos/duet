plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("com.google.gms.google-services")
}

android {
    namespace = "io.github.slowcosmos.duet"
    compileSdk = 35

    defaultConfig {
        applicationId = "io.github.slowcosmos.duet"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }

    // 서명 키는 저장소에 올리지 않고 GitHub Secret(DUET_KEYSTORE)에서 빌드할 때만 꺼내 씀.
    // Firebase에 등록한 SHA-1과 같은 키여야 Google 로그인이 됨.
    val ks = file("../duet.p12")
    signingConfigs {
        create("release") {
            storeFile = ks
            storeType = "pkcs12"
            storePassword = "duet-keystore"
            keyAlias = "duet"
            keyPassword = "duet-keystore"
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            // 키가 없으면(Secret 설정 전) 임시 디버그 키로 서명 → 설치는 되지만 Google 로그인은 안 됨
            signingConfig = if (ks.exists()) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
}

dependencies {
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-auth")
    implementation("com.google.firebase:firebase-firestore")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-play-services:1.9.0")

    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")

    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.glance:glance-appwidget:1.1.1")
    implementation("androidx.glance:glance-material3:1.1.1")
    implementation("androidx.datastore:datastore-preferences:1.1.1")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("com.google.androidbrowserhelper:androidbrowserhelper:2.5.0")
}
