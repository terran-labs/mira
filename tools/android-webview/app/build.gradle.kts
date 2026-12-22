plugins { id("com.android.application") }

val miraVersion = providers.gradleProperty("miraVersion").get()
val appIdSuffix = providers.gradleProperty("miraAppIdSuffix").orNull?.trim().orEmpty()
val miraBundled = providers.gradleProperty("miraBundled").orNull == "true"
val labelSuffix = if (appIdSuffix.isNotEmpty()) " (Dev)" else ""
val keyPath = System.getenv("MIRA_ANDROID_KEYSTORE_PATH")
android {
    namespace = "cc.mira.app"
    compileSdk = 37
    defaultConfig {
        minSdk = 31
        targetSdk = 37
        versionName = miraVersion
        versionCode = providers.gradleProperty("miraVersionCode").get().toInt()
        buildConfigField("boolean", "BUNDLED", miraBundled.toString())
        if (appIdSuffix.isNotEmpty()) applicationIdSuffix = appIdSuffix
    }
    flavorDimensions += "channel"
    productFlavors {
        create("prod") {
            dimension = "channel"
            applicationId = "cc.mira.app"
            manifestPlaceholders["label"] = "Mira$labelSuffix"
            buildConfigField("String", "HOST", "\"mira.cc\"")
        }
        create("beta") {
            dimension = "channel"
            applicationId = "cc.mira.beta"
            manifestPlaceholders["label"] = "Mira Beta$labelSuffix"
            buildConfigField("String", "HOST", "\"beta.mira.cc\"")
        }
    }
    if (keyPath != null) {
        signingConfigs.create("distribution") {
            storeFile = file(keyPath)
            storePassword = requireNotNull(System.getenv("MIRA_ANDROID_KEYSTORE_PASSWORD"))
            keyAlias = requireNotNull(System.getenv("MIRA_ANDROID_KEY_ALIAS"))
            keyPassword = requireNotNull(System.getenv("MIRA_ANDROID_KEY_PASSWORD"))
        }
    }
    buildTypes.getByName("release") {
        signingConfig = signingConfigs.getByName(if (keyPath == null) "debug" else "distribution")
    }
    buildFeatures { buildConfig = true }
    sourceSets.getByName("main").assets.setSrcDirs(
        if (miraBundled) listOf("src/main/assets") else emptyList()
    )
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
}
