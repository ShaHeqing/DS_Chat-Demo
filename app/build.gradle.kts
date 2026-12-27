plugins {
    id("com.android.application")
}

android {
    namespace = "com.example.chatdemo"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.example.chatdemo"
        minSdk = 24
        targetSdk = 35
        versionCode = 13
        versionName = "1.4.3"
    }

    buildTypes {
        release {
            // Signed with the debug key so the optimized build can be tested
            // and installed over debug builds without a private key.
            signingConfig = signingConfigs.getByName("debug")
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
