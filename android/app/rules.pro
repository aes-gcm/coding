# Nothing here is looked up by its name, except what a page calls (WebView).
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-dontwarn org.bouncycastle.**
