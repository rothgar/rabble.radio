plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.google.services) apply false
}

// Firebase: app/google-services.json (gitignored; the Firebase console's
// download for radio.rabble.android, in CI decoded from the
// GOOGLE_SERVICES_JSON secret, docs/DEPLOY.md). The plugin turns it into
// resources the Firebase SDKs read. Applied only when the file is present so
// a checkout without it (a discobox, a contributor) still builds.
if (file("google-services.json").exists()) {
    apply(plugin = libs.plugins.google.services.get().pluginId)
}

android {
    namespace = "radio.rabble.android"
    compileSdk = 37

    defaultConfig {
        applicationId = "radio.rabble.android"
        minSdk = 26
        targetSdk = 37
        // Play refuses an upload whose versionCode it has already seen, so
        // every deploy workflow overrides both per run (versionCode from
        // scripts/lib/android-version.mjs, versionName from
        // scripts/lib/release-version.mjs; see deploy.yml and
        // deploy-production.yml); a plain ./gradlew build keeps the fixed
        // default below.
        versionCode = (project.findProperty("androidVersionCode") as String?)?.toIntOrNull() ?: 1
        versionName = (project.findProperty("androidVersionName") as String?) ?: "0.1.0"

        // Base URL the app talks to: production. Override for a one-off build
        // against the dev site or a local server:
        //   ./gradlew assembleDebug -PrabbleBaseUrl=https://rabble.rodeo
        //   ./gradlew assembleDebug -PrabbleBaseUrl=http://10.0.2.2:3000
        val baseUrl = (project.findProperty("rabbleBaseUrl") as String?)
            ?: "https://rabble.radio"
        buildConfigField("String", "BASE_URL", "\"$baseUrl\"")

        // Sent as X-Rabble-App-Secret on POST /api/crashes (issue #184), which
        // the server checks against its own CRASH_REPORT_SECRET once the owner
        // sets one (docs/DEPLOY.md); empty until then, on both sides.
        //   ./gradlew assembleDebug -PrabbleCrashSecret=<the same value>
        val crashSecret = (project.findProperty("rabbleCrashSecret") as String?) ?: ""
        buildConfigField("String", "CRASH_REPORT_SECRET", "\"$crashSecret\"")
    }

    // Release signing reads from CI env vars (ANDROID_RELEASE_KEYSTORE_PATH/
    // _PASSWORD, ANDROID_RELEASE_KEY_ALIAS, ANDROID_RELEASE_KEY_PASSWORD; see
    // docs/DEPLOY.md) so no keystore material is ever committed. bundleRelease
    // fails without them — only the CI job that has the secrets runs it.
    signingConfigs {
        create("release") {
            storeFile = System.getenv("ANDROID_RELEASE_KEYSTORE_PATH")?.let { file(it) }
            storePassword = System.getenv("ANDROID_RELEASE_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("ANDROID_RELEASE_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_RELEASE_KEY_PASSWORD")
        }
    }

    // Native debug symbols for the Play bundle (the LiveKit SDK ships WebRTC
    // .so files; without these Play's crash reports show raw addresses).
    // Needs an NDK, which the nix shell does not include, so the release job
    // opts in with -PandroidNativeSymbols=true -PandroidNdkVersion=<installed>
    // (deploy-production.yml); a plain ./gradlew build stays NDK-free.
    (project.findProperty("androidNdkVersion") as String?)?.let { ndkVersion = it }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
            if (project.findProperty("androidNativeSymbols") == "true") {
                ndk { debugSymbolLevel = "SYMBOL_TABLE" }
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    packaging {
        resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.livekit.android)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    implementation(libs.androidx.work.runtime)
    // Google Play Billing (issue #484): Plus/Pro subscriptions.
    implementation(libs.billing.ktx)
    // No Analytics, no Crashlytics: the bom only pins versions for what we
    // actually declare below.
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    debugImplementation(libs.androidx.compose.ui.tooling)
    testImplementation(libs.junit)
    testImplementation(libs.json)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.mockk)
}
