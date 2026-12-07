package com.picpocket.nativeige

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.MediaStore
import androidx.work.Constraints
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequest
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

class MediaObserverWorker(
  context: Context,
  params: WorkerParameters,
) : Worker(context, params) {

  override fun doWork(): Result {
    val ctx = applicationContext
    if (!isEnabled(ctx)) return Result.success()
    if (!NativeIgeModule.isPausedPref(ctx)) {
      setMediaTriggerPending(ctx, true)
      triggerSyncNow(ctx)
    }
    schedule(ctx)
    return Result.success()
  }

  companion object {
    private const val WORK_NAME = "picpocket_media_observer"
    private const val SYNC_NOW_WORK_NAME = "picpocket_media_sync_now"
    private const val SCHEDULED_SYNC_WORK_NAME = "picpocket_scheduled_sync"
    private const val KEY_ENABLED = "media_observer_enabled"
    private const val KEY_TRIGGER_PENDING = "media_trigger_pending"
    private const val SCHEDULE_ALARM_REQUEST = 42099
    const val ACTION_SCHEDULED_SYNC = "com.picpocket.nativeige.ACTION_SCHEDULED_SYNC"

    fun setEnabled(context: Context, enabled: Boolean) {
      context.getSharedPreferences(NativeIgeModule.PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(KEY_ENABLED, enabled)
        .apply()
      if (enabled) schedule(context) else cancel(context)
    }

    fun isEnabled(context: Context): Boolean =
      context.getSharedPreferences(NativeIgeModule.PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(KEY_ENABLED, false)

    fun setMediaTriggerPending(context: Context, pending: Boolean) {
      context.getSharedPreferences(NativeIgeModule.PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(KEY_TRIGGER_PENDING, pending)
        .apply()
    }

    fun consumeMediaTriggerPending(context: Context): Boolean {
      val prefs = context.getSharedPreferences(NativeIgeModule.PREFS_NAME, Context.MODE_PRIVATE)
      val pending = prefs.getBoolean(KEY_TRIGGER_PENDING, false)
      if (pending) prefs.edit().putBoolean(KEY_TRIGGER_PENDING, false).apply()
      return pending
    }

    fun schedule(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return
      // Do not require network on the observer itself so newly captured photos
      // still queue an upload even if taken offline or during a brief drop.
      val constraints = Constraints.Builder()
        .addContentUriTrigger(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true)
        .addContentUriTrigger(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true)
        .addContentUriTrigger(MediaStore.Files.getContentUri("external"), true)
        .setTriggerContentUpdateDelay(3, TimeUnit.SECONDS)
        .setTriggerContentMaxDelay(10, TimeUnit.SECONDS)
        .build()

      val request = OneTimeWorkRequest.Builder(MediaObserverWorker::class.java)
        .setConstraints(constraints)
        .build()

      WorkManager.getInstance(context).enqueueUniqueWork(
        WORK_NAME,
        ExistingWorkPolicy.REPLACE,
        request,
      )
    }

    fun cancel(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
    }

    fun scheduleSyncAt(context: Context, triggerAtMs: Long) {
      val delayMs = (triggerAtMs - System.currentTimeMillis()).coerceAtLeast(1_000L)

      // 1. AlarmManager wake-up (works even in Doze without SCHEDULE_EXACT_ALARM).
      try {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        val intent = Intent(context, SyncNotificationReceiver::class.java).setAction(ACTION_SCHEDULED_SYNC)
        val pending = PendingIntent.getBroadcast(
          context,
          SCHEDULE_ALARM_REQUEST,
          intent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        if (alarmManager != null) {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + delayMs, pending)
          } else {
            alarmManager.set(AlarmManager.RTC_WAKEUP, System.currentTimeMillis() + delayMs, pending)
          }
        }
      } catch (_: Throwable) {
      }

      // 2. Delayed WorkManager backup in case the alarm is deferred.
      try {
        val workerClass = Class
          .forName("expo.modules.backgroundtask.BackgroundTaskWork")
          .asSubclass(ListenableWorker::class.java)
        val input = Data.Builder()
          .putString("appScopeKey", context.packageName)
          .build()
        val constraints = Constraints.Builder()
          .setRequiredNetworkType(NetworkType.CONNECTED)
          .build()
        val request = OneTimeWorkRequest.Builder(workerClass)
          .setConstraints(constraints)
          .setInitialDelay(delayMs, TimeUnit.MILLISECONDS)
          .setInputData(input)
          .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
          SCHEDULED_SYNC_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        )
      } catch (_: Throwable) {
      }
    }

    fun cancelScheduledSync(context: Context) {
      try {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        val intent = Intent(context, SyncNotificationReceiver::class.java).setAction(ACTION_SCHEDULED_SYNC)
        val pending = PendingIntent.getBroadcast(
          context,
          SCHEDULE_ALARM_REQUEST,
          intent,
          PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
        )
        if (alarmManager != null && pending != null) {
          alarmManager.cancel(pending)
        }
      } catch (_: Throwable) {
      }
      try {
        WorkManager.getInstance(context).cancelUniqueWork(SCHEDULED_SYNC_WORK_NAME)
      } catch (_: Throwable) {
      }
    }

    @Suppress("UNCHECKED_CAST")
    fun triggerSyncNow(context: Context) {
      try {
        val workerClass = Class
          .forName("expo.modules.backgroundtask.BackgroundTaskWork")
          .asSubclass(ListenableWorker::class.java)
        val input = Data.Builder()
          .putString("appScopeKey", context.packageName)
          .build()
        val constraints = Constraints.Builder()
          .setRequiredNetworkType(NetworkType.CONNECTED)
          .build()
        val request = OneTimeWorkRequest.Builder(workerClass)
          .setConstraints(constraints)
          .setInputData(input)
          .build()
        WorkManager.getInstance(context).enqueueUniqueWork(
          SYNC_NOW_WORK_NAME,
          ExistingWorkPolicy.REPLACE,
          request,
        )
      } catch (_: Throwable) {
      }
    }
  }
}
