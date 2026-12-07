package com.picpocket.nativeige

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.EOFException
import java.lang.ref.WeakReference
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

class NativeIgeModule : Module() {
  private val nextCtrId = AtomicInteger(1)
  private val ctrCiphers = ConcurrentHashMap<Int, Cipher>()
  private val nextSocketId = AtomicInteger(1)
  private val sockets = ConcurrentHashMap<Int, Socket>()
  private val ioPool = Executors.newCachedThreadPool()

  companion object {
    const val CHANNEL_ID = "picpocket_sync"
    const val NOTIFICATION_ID = 4201
    const val PREFS_NAME = "picpocket_sync_prefs"
    const val KEY_PAUSED = "sync_paused"
    const val ACTION_PAUSE_SYNC = "com.picpocket.ACTION_PAUSE_SYNC"
    const val ACTION_RESUME_SYNC = "com.picpocket.ACTION_RESUME_SYNC"

    @Volatile
    private var activeModule: WeakReference<NativeIgeModule>? = null

    fun setPausedPref(context: Context, paused: Boolean) {
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .edit()
        .putBoolean(KEY_PAUSED, paused)
        .apply()
    }

    fun isPausedPref(context: Context): Boolean =
      context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        .getBoolean(KEY_PAUSED, false)

    fun emitAction(action: String) {
      try {
        activeModule?.get()?.sendEvent("onSyncAction", mapOf("action" to action))
      } catch (_: Throwable) {
      }
    }

    fun buildNotification(
      context: Context,
      title: String,
      body: String,
      done: Int,
      total: Int,
      paused: Boolean,
    ): Notification? {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return null
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(
          CHANNEL_ID,
          "Folder Backup",
          NotificationManager.IMPORTANCE_LOW,
        ).apply {
          description = "Shows progress for automatic folder backups"
          setShowBadge(false)
        }
        manager.createNotificationChannel(channel)
      }

      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val tapPending = if (launchIntent != null) {
        PendingIntent.getActivity(
          context,
          1,
          launchIntent,
          PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
      } else {
        null
      }

      val actionIntent = Intent(context, SyncNotificationReceiver::class.java).apply {
        action = if (paused) ACTION_RESUME_SYNC else ACTION_PAUSE_SYNC
      }
      val actionPending = PendingIntent.getBroadcast(
        context,
        if (paused) 3 else 2,
        actionIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )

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
        .setOngoing(!paused && total > 0)
        .setOnlyAlertOnce(true)
        .addAction(
          Notification.Action.Builder(
            if (paused) android.R.drawable.ic_media_play else android.R.drawable.ic_media_pause,
            if (paused) "Resume" else "Pause",
            actionPending,
          ).build(),
        )

      if (tapPending != null) {
        builder.setContentIntent(tapPending)
      }

      if (!paused) {
        if (total > 0) {
          builder.setProgress(total, done.coerceIn(0, total), false)
        } else {
          builder.setProgress(0, 0, true)
        }
      } else {
        builder.setProgress(0, 0, false)
      }

      return builder.build()
    }

    fun renderNotification(
      context: Context,
      title: String,
      body: String,
      done: Int,
      total: Int,
      paused: Boolean,
    ) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val notification = buildNotification(context, title, body, done, total, paused) ?: return
      try {
        manager.notify(NOTIFICATION_ID, notification)
      } catch (_: SecurityException) {
        // POST_NOTIFICATIONS not granted yet on Android 13+.
      }
    }

    fun cancelNotification(context: Context) {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      manager.cancel(NOTIFICATION_ID)
    }
  }

  override fun definition() = ModuleDefinition {
    Name("NativeIge")
    Events("onSyncAction")

    OnCreate {
      activeModule = WeakReference(this@NativeIgeModule)
    }

    OnDestroy {
      if (activeModule?.get() === this@NativeIgeModule) {
        activeModule = null
      }
    }

    Function("encrypt") { key: ByteArray, iv: ByteArray, data: ByteArray ->
      ige(Cipher.ENCRYPT_MODE, key, iv, data)
    }

    Function("decrypt") { key: ByteArray, iv: ByteArray, data: ByteArray ->
      ige(Cipher.DECRYPT_MODE, key, iv, data)
    }

    Function("gcmSeal") { key: ByteArray, iv: ByteArray, plain: ByteArray ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      val body = cipher.doFinal(plain)
      val out = ByteArray(iv.size + body.size)
      System.arraycopy(iv, 0, out, 0, iv.size)
      System.arraycopy(body, 0, out, iv.size, body.size)
      out
    }

    Function("gcmOpen") { key: ByteArray, iv: ByteArray, sealedBody: ByteArray ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, iv))
      cipher.doFinal(sealedBody)
    }

    Function("ctrCreate") { key: ByteArray, iv: ByteArray ->
      val cipher = Cipher.getInstance("AES/CTR/NoPadding")
      cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), IvParameterSpec(iv))
      val id = nextCtrId.getAndIncrement()
      ctrCiphers[id] = cipher
      id
    }

    Function("ctrProcess") { id: Int, data: ByteArray ->
      val cipher = ctrCiphers[id] ?: throw IllegalStateException("Missing CTR handle")
      cipher.update(data) ?: ByteArray(0)
    }

    Function("sha1") { data: ByteArray ->
      MessageDigest.getInstance("SHA-1").digest(data)
    }

    Function("sha256") { data: ByteArray ->
      MessageDigest.getInstance("SHA-256").digest(data)
    }

    Function("hmacSha256") { key: ByteArray, data: ByteArray ->
      val mac = Mac.getInstance("HmacSHA256")
      mac.init(SecretKeySpec(key, "HmacSHA256"))
      mac.doFinal(data)
    }

    Function("showSyncNotification") { title: String, body: String, done: Int, total: Int, paused: Boolean ->
      appContext.reactContext?.let {
        if (paused) {
          SyncForegroundService.stop(it)
          renderNotification(it, title, body, done, total, true)
        } else {
          SyncForegroundService.start(it, title, body, done, total, false)
        }
      }
      Unit
    }

    Function("hideSyncNotification") {
      appContext.reactContext?.let {
        SyncForegroundService.stop(it)
        cancelNotification(it)
      }
      Unit
    }

    Function("isSyncPaused") {
      appContext.reactContext?.let { isPausedPref(it) } ?: false
    }

    Function("setSyncPaused") { paused: Boolean ->
      appContext.reactContext?.let { setPausedPref(it, paused) }
      Unit
    }

    Function("setMediaObserverEnabled") { enabled: Boolean ->
      appContext.reactContext?.let { MediaObserverWorker.setEnabled(it, enabled) }
      Unit
    }

    Function("consumeMediaTrigger") {
      appContext.reactContext?.let { MediaObserverWorker.consumeMediaTriggerPending(it) } ?: false
    }

    Function("scheduleSyncAt") { triggerAtMs: Double ->
      appContext.reactContext?.let { MediaObserverWorker.scheduleSyncAt(it, triggerAtMs.toLong()) }
      Unit
    }

    Function("cancelScheduledSync") {
      appContext.reactContext?.let { MediaObserverWorker.cancelScheduledSync(it) }
      Unit
    }

    Function("isBatteryOptimizationIgnored") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return@Function true
      val ctx = appContext.reactContext ?: return@Function true
      val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return@Function true
      pm.isIgnoringBatteryOptimizations(ctx.packageName)
    }

    Function("requestIgnoreBatteryOptimizations") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return@Function false
      val ctx = appContext.reactContext ?: return@Function false
      val host = appContext.currentActivity ?: ctx
      try {
        val intent = Intent(
          Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
          Uri.parse("package:${ctx.packageName}"),
        ).apply {
          if (appContext.currentActivity == null) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        host.startActivity(intent)
        true
      } catch (_: Throwable) {
        try {
          val fallback = Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).apply {
            if (appContext.currentActivity == null) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          }
          host.startActivity(fallback)
          true
        } catch (_: Throwable) {
          false
        }
      }
    }

    AsyncFunction("tcpConnect") { host: String, port: Int, timeoutMs: Int, promise: Promise ->
      ioPool.execute {
        try {
          val socket = Socket()
          socket.tcpNoDelay = true
          socket.sendBufferSize = 256 * 1024
          socket.receiveBufferSize = 256 * 1024
          socket.connect(InetSocketAddress(host, port), timeoutMs)
          val id = nextSocketId.getAndIncrement()
          sockets[id] = socket
          promise.resolve(id)
        } catch (t: Throwable) {
          promise.reject("TCP_CONNECT", t.message ?: "TCP connect failed", t)
        }
      }
    }

    AsyncFunction("tcpRead") { id: Int, maxBytes: Int, promise: Promise ->
      ioPool.execute {
        val socket = sockets[id]
        if (socket == null || socket.isClosed) {
          promise.reject("TCP_CLOSED", "Socket closed", null)
          return@execute
        }
        try {
          val buf = ByteArray(maxBytes.coerceIn(1, 512 * 1024))
          val read = socket.getInputStream().read(buf)
          if (read < 0) {
            promise.reject("TCP_EOF", "Connection closed by peer", EOFException())
          } else if (read == buf.size) {
            promise.resolve(buf)
          } else {
            promise.resolve(buf.copyOf(read))
          }
        } catch (t: Throwable) {
          promise.reject("TCP_READ", t.message ?: "TCP read failed", t)
        }
      }
    }

    AsyncFunction("tcpWrite") { id: Int, data: ByteArray, promise: Promise ->
      ioPool.execute {
        val socket = sockets[id]
        if (socket == null || socket.isClosed) {
          promise.reject("TCP_CLOSED", "Socket closed", null)
          return@execute
        }
        try {
          val out = socket.getOutputStream()
          out.write(data)
          out.flush()
          promise.resolve(null)
        } catch (t: Throwable) {
          promise.reject("TCP_WRITE", t.message ?: "TCP write failed", t)
        }
      }
    }

    Function("tcpClose") { id: Int ->
      val socket = sockets.remove(id)
      try {
        socket?.close()
      } catch (_: Throwable) {
      }
    }
  }

  private fun ige(mode: Int, key: ByteArray, iv: ByteArray, data: ByteArray): ByteArray {
    require(data.size % 16 == 0) { "IGE needs whole AES blocks." }
    require(iv.size == 32) { "IGE needs a 32-byte IV." }
    val cipher = Cipher.getInstance("AES/ECB/NoPadding")
    cipher.init(mode, SecretKeySpec(key, "AES"))

    val out = ByteArray(data.size)
    val block = ByteArray(16)
    val prevCipher = iv.copyOfRange(0, 16)
    val prevPlain = iv.copyOfRange(16, 32)

    var offset = 0
    if (mode == Cipher.ENCRYPT_MODE) {
      while (offset < data.size) {
        for (i in 0 until 16) {
          block[i] = (data[offset + i].toInt() xor prevCipher[i].toInt()).toByte()
        }
        cipher.doFinal(block, 0, 16, out, offset)
        for (i in 0 until 16) {
          val c = (out[offset + i].toInt() xor prevPlain[i].toInt()).toByte()
          out[offset + i] = c
          prevCipher[i] = c
          prevPlain[i] = data[offset + i]
        }
        offset += 16
      }
    } else {
      while (offset < data.size) {
        for (i in 0 until 16) {
          block[i] = (data[offset + i].toInt() xor prevPlain[i].toInt()).toByte()
        }
        cipher.doFinal(block, 0, 16, out, offset)
        for (i in 0 until 16) {
          val p = (out[offset + i].toInt() xor prevCipher[i].toInt()).toByte()
          out[offset + i] = p
          prevCipher[i] = data[offset + i]
          prevPlain[i] = p
        }
        offset += 16
      }
    }
    return out
  }
}
