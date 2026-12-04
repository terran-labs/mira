plugins { id("com.android.application") }
android {
    namespace = "cc.mira.app"
    compileSdk = 37
    defaultConfig { applicationId = "cc.mira.app"; minSdk = 33; targetSdk = 37; versionCode = 3; versionName = "0.3" }
    buildFeatures { buildConfig = true }
    // The site the bundled build stands in for (its origin, and so its room server): -PmiraHost=mira.cc
    defaultConfig.buildConfigField("String", "HOST", "\"${project.findProperty("miraHost") ?: "beta.mira.cc"}\"")
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    // The web build lives in app/src/main/assets (build.sh copies it there); keep its hashed
    // names uncompressed so the WebView can stream the wasm and the large chunks.
    androidResources { noCompress += listOf("wasm", "js", "json", "woff2") }
}
dependencies {
    // WebViewAssetLoader: the package's files on an https origin, so storage, workers and
    // audio worklets behave as they do on the web.
    implementation("androidx.webkit:webkit:1.12.1")
}
