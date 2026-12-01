# ProGuard / R8 rules for GARP Android client
-keep class com.garp.tracker.** { *; }
-keepattributes *Annotation*, InnerClasses
-dontnote kotlinx.serialization.**
