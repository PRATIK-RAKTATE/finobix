# WorkManager opens its Room database through a reflected no-argument constructor.
-keepclassmembers class androidx.work.impl.WorkDatabase_Impl {
    <init>();
}
