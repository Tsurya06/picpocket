package com.picpocket.nativeige

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.media.ExifInterface
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PowerManager
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.provider.Settings
import androidx.core.app.NotificationCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.EOFException
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.lang.ref.WeakReference
import java.net.InetSocketAddress
import java.net.Socket
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Locale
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

    Function("showUploadNotification") { title: String, body: String, done: Int, total: Int ->
      appContext.reactContext?.let {
        UploadForegroundService.start(it, title, body, done, total)
      }
      Unit
    }

    Function("hideUploadNotification") {
      appContext.reactContext?.let { UploadForegroundService.stop(it) }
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

    Function("canOpenAutostartSettings") {
      val ctx = appContext.reactContext ?: return@Function false
      autostartIntents(ctx).isNotEmpty() || isAggressiveOem()
    }

    Function("openAutostartSettings") {
      val ctx = appContext.reactContext ?: return@Function false
      val host = appContext.currentActivity ?: ctx
      for (intent in autostartIntents(ctx)) {
        try {
          if (appContext.currentActivity == null) intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          host.startActivity(intent)
          return@Function true
        } catch (_: Throwable) {
          // Try next OEM component.
        }
      }
      try {
        val appInfo = Intent(
          Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.parse("package:${ctx.packageName}"),
        ).apply {
          if (appContext.currentActivity == null) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        host.startActivity(appInfo)
        true
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("saveToPublicFolder") { sourceUri: String, fileName: String, mimeType: String, promise: Promise ->
      ioPool.execute {
        val ctx = appContext.reactContext
        if (ctx == null) {
          promise.reject("NO_CONTEXT", "App context unavailable", null)
          return@execute
        }
        try {
          val resolver = ctx.contentResolver
          val openInput = {
            if (sourceUri.startsWith("content://")) {
              resolver.openInputStream(Uri.parse(sourceUri))
            } else {
              val path = if (sourceUri.startsWith("file://")) Uri.parse(sourceUri).path else sourceUri
              if (path != null) FileInputStream(File(path)) else null
            }
          }

          val safeMime = if (mimeType.isNotBlank()) mimeType else "application/octet-stream"

          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI
            val relativePath = "${Environment.DIRECTORY_DOWNLOADS}/PicPocket"
            val values = ContentValues().apply {
              put(MediaStore.MediaColumns.DISPLAY_NAME, fileName)
              put(MediaStore.MediaColumns.MIME_TYPE, safeMime)
              put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
              put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val destUri = resolver.insert(collection, values)
              ?: throw IllegalStateException("Could not create MediaStore entry")
            try {
              openInput().use { input ->
                if (input == null) throw IllegalStateException("Could not open source file")
                resolver.openOutputStream(destUri).use { output ->
                  if (output == null) throw IllegalStateException("Could not open destination stream")
                  input.copyTo(output)
                }
              }
              values.clear()
              values.put(MediaStore.MediaColumns.IS_PENDING, 0)
              resolver.update(destUri, values, null, null)
              showDownloadNotification(ctx, destUri, fileName, safeMime)
              promise.resolve("$relativePath/$fileName")
            } catch (t: Throwable) {
              resolver.delete(destUri, null, null)
              throw t
            }
          } else {
            val baseDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
            val targetDir = File(baseDir, "PicPocket")
            if (!targetDir.exists()) targetDir.mkdirs()
            val outFile = File(targetDir, fileName)
            openInput().use { input ->
              if (input == null) throw IllegalStateException("Could not open source file")
              FileOutputStream(outFile).use { output -> input.copyTo(output) }
            }
            MediaScannerConnection.scanFile(ctx, arrayOf(outFile.absolutePath), arrayOf(safeMime)) { _, scannedUri ->
              if (scannedUri != null) {
                showDownloadNotification(ctx, scannedUri, fileName, safeMime)
              }
            }
            promise.resolve(outFile.absolutePath)
          }
        } catch (t: Throwable) {
          promise.reject("SAVE_FAILED", t.message ?: "Could not save file", t)
        }
      }
    }

    AsyncFunction("getFileFacts") { uriString: String, promise: Promise ->
      ioPool.execute {
        val ctx = appContext.reactContext
        if (ctx == null) {
          promise.resolve(null)
          return@execute
        }
        try {
          val uri = Uri.parse(uriString)
          var size = 0L
          var modifiedAt = 0L
          var takenAt = 0L

          if (uriString.startsWith("content://")) {
            ctx.contentResolver.query(
              uri,
              arrayOf(OpenableColumns.SIZE, DocumentsContract.Document.COLUMN_LAST_MODIFIED),
              null,
              null,
              null,
            )?.use { cursor ->
              if (cursor.moveToFirst()) {
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
                val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
                if (modIdx >= 0 && !cursor.isNull(modIdx)) modifiedAt = cursor.getLong(modIdx)
              }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
              try {
                ctx.contentResolver.openInputStream(uri)?.use { stream ->
                  takenAt = readExifDateMs(ExifInterface(stream))
                }
              } catch (_: Throwable) {
                // Non-image or stream without EXIF.
              }
            }
          } else {
            val path = if (uriString.startsWith("file://")) uri.path else uriString
            if (path != null) {
              val f = File(path)
              if (f.exists()) {
                size = f.length()
                modifiedAt = f.lastModified()
                try {
                  takenAt = readExifDateMs(ExifInterface(path))
                } catch (_: Throwable) {
                  // Ignore non-EXIF files.
                }
              }
            }
          }

          promise.resolve(
            mapOf(
              "size" to size.toDouble(),
              "modifiedAt" to modifiedAt.toDouble(),
              "takenAt" to takenAt.toDouble(),
            ),
          )
        } catch (_: Throwable) {
          promise.resolve(null)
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

  private fun readExifDateMs(exif: ExifInterface): Long {
    val raw = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL)
      ?: exif.getAttribute(ExifInterface.TAG_DATETIME_DIGITIZED)
      ?: exif.getAttribute(ExifInterface.TAG_DATETIME)
      ?: return 0L
    return try {
      val fmt = SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US)
      val parsed = fmt.parse(raw.trim())?.time ?: 0L
      if (parsed in 631_152_000_000L..System.currentTimeMillis() + 86_400_000L) parsed else 0L
    } catch (_: Throwable) {
      0L
    }
  }

  private fun showDownloadNotification(
    context: Context,
    contentUri: Uri,
    fileName: String,
    mimeType: String,
  ) {
    try {
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        ?: return
      val channelId = "picpocket_downloads"
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val channel = NotificationChannel(
          channelId,
          "Saved files",
          NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
          description = "Shows when photos or files finish saving to Downloads/PicPocket"
        }
        manager.createNotificationChannel(channel)
      }
      val viewIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, mimeType)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      val notificationId = 4300 + ((System.currentTimeMillis() and 0x7fff).toInt())
      val pending = PendingIntent.getActivity(
        context,
        notificationId,
        viewIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val notification = NotificationCompat.Builder(context, channelId)
        .setSmallIcon(android.R.drawable.stat_sys_download_done)
        .setContentTitle("Saved to Downloads/PicPocket")
        .setContentText("$fileName · Tap to open")
        .setContentIntent(pending)
        .setAutoCancel(true)
        .build()
      manager.notify(notificationId, notification)
    } catch (_: Throwable) {
      // Missing POST_NOTIFICATIONS permission must not fail the file save.
    }
  }

  private fun isAggressiveOem(): Boolean {
    val maker = Build.MANUFACTURER.lowercase(Locale.US)
    return maker.contains("xiaomi") ||
      maker.contains("redmi") ||
      maker.contains("poco") ||
      maker.contains("oppo") ||
      maker.contains("realme") ||
      maker.contains("oneplus") ||
      maker.contains("vivo") ||
      maker.contains("iqoo") ||
      maker.contains("samsung") ||
      maker.contains("huawei") ||
      maker.contains("honor")
  }

  private fun autostartIntents(context: Context): List<Intent> {
    val candidates = listOf(
      ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
      ComponentName("com.letv.android.letvsafe", "com.letv.android.letvsafe.AutobootManageActivity"),
      ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
      ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"),
      ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
      ComponentName("com.coloros.safecenter", "com.coloros.safecenter.startupapp.StartupAppListActivity"),
      ComponentName("com.oppo.safe", "com.oppo.safe.permission.startup.StartupAppListActivity"),
      ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.AddWhiteListActivity"),
      ComponentName("com.iqoo.secure", "com.iqoo.secure.ui.phoneoptimize.BgStartUpManager"),
      ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
      ComponentName("com.samsung.android.lool", "com.samsung.android.sm.ui.battery.BatteryActivity"),
      ComponentName("com.asus.mobilemanager", "com.asus.mobilemanager.entry.FunctionActivity"),
    )
    val pm = context.packageManager
    val resolved = mutableListOf<Intent>()
    for (component in candidates) {
      val intent = Intent().setComponent(component)
      if (pm.resolveActivity(intent, 0) != null) {
        resolved.add(intent)
      }
    }
    return resolved
  }
}
