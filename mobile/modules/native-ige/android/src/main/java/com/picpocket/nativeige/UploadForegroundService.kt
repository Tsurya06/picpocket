package com.picpocket.nativeige

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import androidx.core.content.ContextCompat

/**
 * Keeps a user-started photo upload alive and visible while PicPocket is in the
 * background or the screen is locked. Separate from [SyncForegroundService] so
 * a manual upload does not overwrite the folder-sync notification (or expose
 * its pause action).
 */
class UploadForegroundService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null
  private val handler = Handler(Looper.getMainLooper())
  private val stopRunnable = Runnable { stopSelf() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Backing up photos…"
    val body = intent?.getStringExtra(EXTRA_BODY) ?: "Uploading to your vault"
    val done = intent?.getIntExtra(EXTRA_DONE, 0) ?: 0
    val total = intent?.getIntExtra(EXTRA_TOTAL, 0) ?: 0

    val notification = buildNotification(this, title, body, done, total)
    if (notification == null) {
      // Nothing to show (no notification manager): drop any stale upload
      // notification so it cannot keep reporting a dead upload.
      cancelNotification(this)
      stopSelf()
      return START_NOT_STICKY
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (_: Throwable) {
      // The system can refuse a foreground start (background start limits,
      // missing FOREGROUND_SERVICE_DATA_SYNC, revoked notification grant).
      // Still show the progress as a plain notification. [stop] cancels it.
      renderNotification(this, title, body, done, total)
      stopSelf()
      return START_NOT_STICKY
    }
    holdWakeLock()
    // If the JS side dies without hiding the notification (swiped-away app,
    // crashed upload), do not leave an "ongoing" notification forever.
    handler.removeCallbacks(stopRunnable)
    handler.postDelayed(stopRunnable, 30 * 60 * 1000L)
    return START_NOT_STICKY
  }

  /**
   * A foreground service keeps the process alive, but the CPU can still sleep
   * once the screen turns off. This lock is released in [onDestroy], and the
   * 30-minute stop timeout below bounds it if the JS side disappears.
   */
  private fun holdWakeLock() {
    if (wakeLock == null) {
      val manager = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "PicPocket:upload").apply {
        setReferenceCounted(false)
      }
    }
    try {
      if (wakeLock?.isHeld != true) wakeLock?.acquire()
    } catch (_: Throwable) {
      // A missing WAKE_LOCK permission must not take the upload down.
    }
  }

  override fun onDestroy() {
    handler.removeCallbacks(stopRunnable)
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
    // The service owns notification 4202; never leave it behind, including
    // when the 30-minute timeout stops the service by itself.
    cancelNotification(this)
    super.onDestroy()
  }

  companion object {
    const val CHANNEL_ID = "picpocket_upload"
    const val NOTIFICATION_ID = 4202
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_BODY = "body"
    private const val EXTRA_DONE = "done"
    private const val EXTRA_TOTAL = "total"

    fun buildNotification(
      context: Context,
      title: String,
      body: String,
      done: Int,
      total: Int,
    ): Notification? {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return null
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Photo upload",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "Shows progress while photos upload to your vault"
          setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
      }

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val tapPending = launchIntent?.let {
        PendingIntent.getActivity(
          context,
          1,
          it,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      }

      val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Notification.Builder(context, CHANNEL_ID)
      } else {
        @Suppress("DEPRECATION")
        Notification.Builder(context)
      }

      builder
        .setSmallIcon(android.R.drawable.stat_sys_upload)
        .setContentTitle(title)
        .setContentText(body)
        .setOngoing(true)
        .setOnlyAlertOnce(true)

      if (total > 0) {
        builder.setProgress(total, done.coerceIn(0, total), false)
      } else {
        builder.setProgress(0, 0, true)
      }

      if (tapPending != null) {
        builder.setContentIntent(tapPending)
      }

      return builder.build()
    }

    fun renderNotification(
      context: Context,
      title: String,
      body: String,
      done: Int,
      total: Int,
    ) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val notification = buildNotification(context, title, body, done, total) ?: return
      try {
        manager.notify(NOTIFICATION_ID, notification)
      } catch (_: SecurityException) {
        // POST_NOTIFICATIONS not granted on Android 13+.
      }
    }

    fun start(context: Context, title: String, body: String, done: Int, total: Int) {
      val intent = Intent(context, UploadForegroundService::class.java).apply {
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_BODY, body)
        putExtra(EXTRA_DONE, done)
        putExtra(EXTRA_TOTAL, total)
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (_: Throwable) {
        renderNotification(context, title, body, done, total)
      }
    }

    fun cancelNotification(context: Context) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      try {
        manager.cancel(NOTIFICATION_ID)
      } catch (_: SecurityException) {
        // POST_NOTIFICATIONS not granted on Android 13+.
      }
    }

    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, UploadForegroundService::class.java))
      } catch (_: Throwable) {
      }
      // Stopping the service is not enough: the foreground start can have
      // failed, leaving only the fallback notification (or no service at all),
      // in which case stopService does nothing and notification 4202 stays.
      cancelNotification(context)
    }
  }
}
