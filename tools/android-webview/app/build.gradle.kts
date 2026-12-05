plugins { id("com.android.application") }
android {
    namespace = "cc.mira.app"
    compileSdk = 37
    defaultConfig { minSdk = 33; targetSdk = 37; versionCode = 3; versionName = "0.3" }
    buildFeatures { buildConfig = true; resValues = true }
    // Two apps from one shell (owner, 4 December 2026): "Mira Beta" opens the beta site and "Mira"
    // the production site, each as its own package so both can sit on one phone. HOST is the site
    // the app opens, and the origin the bundled build stands in for when BUNDLED is set.
    flavorDimensions += "site"
    productFlavors {
        create("beta") { dimension = "site"; applicationId = "cc.mira.beta"; resValue("string", "app_name", "Mira Beta"); buildConfigField("String", "HOST", "\"beta.mira.cc\"") }
        create("production") { dimension = "site"; applicationId = "cc.mira.app"; resValue("string", "app_name", "Mira"); buildConfigField("String", "HOST", "\"mira.cc\"") }
    }
    // -PmiraBundled=true: carry the web build inside the package (build.sh --bundled) and serve it as
    // https://HOST/ instead of loading the live site; for benchmarks of one exact build, and offline.
    defaultConfig.buildConfigField("boolean", "BUNDLED", "${project.findProperty("miraBundled") == "true"}")
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    // A bundled web build lives in app/src/main/assets (build.sh copies it there); keep its hashed
    // names uncompressed so the WebView can stream the wasm and the large chunks.
    androidResources { noCompress += listOf("wasm", "js", "json", "woff2") }
}
dependencies {
    // WebViewAssetLoader: the package's files on an https origin, so storage, workers and
    // audio worklets behave as they do on the web.
    implementation("androidx.webkit:webkit:1.12.1")
}
