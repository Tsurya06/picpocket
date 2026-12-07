package com.picpocket.nativeige

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class SyncNotificationReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    when (action) {
      NativeIgeModule.ACTION_PAUSE_SYNC -> {
        NativeIgeModule.setPausedPref(context, true)
        SyncForegroundService.stop(context)
        NativeIgeModule.renderNotification(
          context = context,
          title = "Backup paused",
          body = "Tap Resume to continue backing up",
          done = 0,
          total = 0,
          paused = true,
        )
        NativeIgeModule.emitAction("pause")
      }
      NativeIgeModule.ACTION_RESUME_SYNC -> {
        NativeIgeModule.setPausedPref(context, false)
        NativeIgeModule.renderNotification(
          context = context,
          title = "Resuming backup…",
          body = "Preparing folder sync",
          done = 0,
          total = 0,
          paused = false,
        )
        MediaObserverWorker.setMediaTriggerPending(context, true)
        MediaObserverWorker.triggerSyncNow(context)
        NativeIgeModule.emitAction("resume")
      }
      MediaObserverWorker.ACTION_SCHEDULED_SYNC -> {
        if (!NativeIgeModule.isPausedPref(context)) {
          MediaObserverWorker.triggerSyncNow(context)
        }
      }
    }
  }
}
