// Test-only Gradle init script for the native lifecycle validation branch. It adds the Robolectric
// test runtime and keeps Android resources for plugin unit tests. It changes no production source,
// no build file, and no packaging/signing/publishing task.
allprojects {
    plugins.withId("com.android.library") {
        dependencies.add("testImplementation", "org.robolectric:robolectric:4.13")
        val android = extensions.getByName("android")
        val testOptions = android.javaClass.getMethod("getTestOptions").invoke(android)
        val unitTests = testOptions.javaClass.getMethod("getUnitTests").invoke(testOptions)
        unitTests.javaClass.getMethod("setIncludeAndroidResources", Boolean::class.javaPrimitiveType).invoke(unitTests, true)
    }
}
