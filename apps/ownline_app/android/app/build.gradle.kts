import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Release signing keys (git-ignored; backup in D:/工作文档/ownline/签名/):
// - OwnLine:  android/key.properties
// - NoonPing: android/noonping-key.properties
// Every update must be signed with the same key, or phones refuse to install it over the old version.
val keystoreProperties = Properties().apply {
    val f = rootProject.file("key.properties")
    if (f.exists()) f.reader(Charsets.UTF_8).use { load(it) }
}
val noonpingKeystoreProperties = Properties().apply {
    val f = rootProject.file("noonping-key.properties")
    if (f.exists()) f.reader(Charsets.UTF_8).use { load(it) }
}

// NoonPing App build (DUPLEX_APP=1): installs side-by-side with OwnLine as "NoonPing"
// (com.noonping.app), signed with its own dedicated release keystore so OwnLine's key is never touched.
// Build: DUPLEX_APP=1 flutter build apk --release --target-platform android-arm64 --dart-define=API_BASE=https://noonping.com -t lib/main_duplex.dart
val duplexApp = System.getenv("DUPLEX_APP") == "1"

android {
    namespace = "net.ownline.ownline_app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        // Required by ota_update (the in-app updater).
        isCoreLibraryDesugaringEnabled = true
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = if (duplexApp) "com.noonping.app" else "net.ownline.app"
        if (duplexApp) {
            ndk {
                abiFilters.clear()
                abiFilters.add("arm64-v8a")
            }
        }
        manifestPlaceholders["appLabel"] = if (duplexApp) "NoonPing" else "OwnLine"
        manifestPlaceholders["appIcon"] = if (duplexApp) "@mipmap/ic_launcher_noonping" else "@mipmap/ic_launcher"
        manifestPlaceholders["launchTheme"] = if (duplexApp) "@style/NoonPingLaunchTheme" else "@style/LaunchTheme"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    if (duplexApp) {
        packaging { jniLibs { useLegacyPackaging = true } }
        sourceSets.getByName("main").apply {
            assets.srcDir("src/noonping/assets")
            java.srcDir("src/noonping/kotlin")
            java.srcDir("src/noonping/java")
        }
        for (buildType in listOf("debug", "profile", "release")) {
            sourceSets.maybeCreate(buildType).apply {
                manifest.srcFile("src/noonping/AndroidManifest.xml")
            }
        }
    } else {
        sourceSets.getByName("main").apply {
            jniLibs.setSrcDirs(emptyList<String>())
            java.srcDir("src/ownline/kotlin")
        }
    }

    signingConfigs {
        create("release") {
            keyAlias = keystoreProperties["keyAlias"] as String?
            keyPassword = keystoreProperties["keyPassword"] as String?
            storeFile = (keystoreProperties["storeFile"] as String?)?.let { file(it) }
            storePassword = keystoreProperties["storePassword"] as String?
        }
        create("noonpingRelease") {
            keyAlias = noonpingKeystoreProperties["keyAlias"] as String?
            keyPassword = noonpingKeystoreProperties["keyPassword"] as String?
            storeFile = (noonpingKeystoreProperties["storeFile"] as String?)?.let { file(it) }
            storePassword = noonpingKeystoreProperties["storePassword"] as String?
        }
    }

    buildTypes {
        release {
            if (duplexApp) proguardFiles("proguard-pjsip.pro")
            // Without the matching key properties file, the build fails instead of silently falling back to debug.
            signingConfig = signingConfigs.getByName(if (duplexApp) "noonpingRelease" else "release")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    if (duplexApp) {
        implementation("com.google.zxing:core:3.5.3")
    }
}
