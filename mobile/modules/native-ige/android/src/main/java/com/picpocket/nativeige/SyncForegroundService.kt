package com.picpocket.nativeige

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

class SyncForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: "Backing up photos…"
    val body = intent?.getStringExtra(EXTRA_BODY) ?: "Uploading encrypted media"
    val done = intent?.getIntExtra(EXTRA_DONE, 0) ?: 0
    val total = intent?.getIntExtra(EXTRA_TOTAL, 0) ?: 0
    val paused = intent?.getBooleanExtra(EXTRA_PAUSED, false) ?: false

    val notification = NativeIgeModule.buildNotification(
      context = this,
      title = title,
      body = body,
      done = done,
      total = total,
      paused = paused,
    )
    if (notification != null) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          NativeIgeModule.NOTIFICATION_ID,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
        )
      } else {
        startForeground(NativeIgeModule.NOTIFICATION_ID, notification)
      }
    }
    return START_NOT_STICKY
  }

  companion object {
    private const val EXTRA_TITLE = "title"
    private const val EXTRA_BODY = "body"
    private const val EXTRA_DONE = "done"
    private const val EXTRA_TOTAL = "total"
    private const val EXTRA_PAUSED = "paused"

    fun start(
      context: Context,
      title: String,
      body: String,
      done: Int,
      total: Int,
      paused: Boolean,
    ) {
      val intent = Intent(context, SyncForegroundService::class.java).apply {
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_BODY, body)
        putExtra(EXTRA_DONE, done)
        putExtra(EXTRA_TOTAL, total)
        putExtra(EXTRA_PAUSED, paused)
      }
      try {
        ContextCompat.startForegroundService(context, intent)
      } catch (_: Throwable) {
        NativeIgeModule.renderNotification(context, title, body, done, total, paused)
      }
    }

    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, SyncForegroundService::class.java))
      } catch (_: Throwable) {
      }
    }
  }
}
