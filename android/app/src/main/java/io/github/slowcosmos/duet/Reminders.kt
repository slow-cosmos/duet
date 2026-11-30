package io.github.slowcosmos.duet

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.Source
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/**
 * 알림: 웹앱에서 Day 항목에 시간(time: "HH:MM")을 정하면
 *  - 그날 오전 8시: 오늘 알림 받을 할 일 모아서 한 번
 *  - 정한 시간 5분 전: 그 할 일
 * 15분마다(그리고 앱·위젯을 열 때) 앞으로 2주치를 읽어 폰에 예약해 둠 → 인터넷이 없어도 예약된 알림은 옴
 */
object Reminders {
    private const val CHANNEL = "duet_reminders"
    private const val DAYS_AHEAD = 14L
    private const val MORNING_HOUR = 8
    private const val BEFORE_MIN = 5L

    data class Alarm(val id: String, val at: Long, val title: String, val text: String, val key: String, val kind: String, val itemId: String)

    private fun prefs(c: Context) = c.getSharedPreferences("duet_alarms", Context.MODE_PRIVATE)

    fun ensureChannel(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "할 일 알림", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "알림 시간을 정한 할 일 (오전 8시, 5분 전)"
                }
            )
        }
    }

    /** 15분마다 동기화 + 지금 한 번 */
    fun schedulePeriodic(c: Context) {
        val wm = WorkManager.getInstance(c)
        wm.enqueueUniquePeriodicWork(
            "duet-reminders", ExistingPeriodicWorkPolicy.KEEP,
            PeriodicWorkRequestBuilder<ReminderSyncWorker>(15, TimeUnit.MINUTES).build(),
        )
    }

    fun syncSoon(c: Context, delaySec: Long = 0) {
        schedulePeriodic(c)
        WorkManager.getInstance(c).enqueueUniqueWork(
            "duet-reminders-now", ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<ReminderSyncWorker>().setInitialDelay(delaySec, TimeUnit.SECONDS).build(),
        )
    }

    suspend fun sync(c: Context) {
        val user = FirebaseAuth.getInstance().currentUser
        val wanted = mutableListOf<Alarm>()
        if (user != null) {
            val now = System.currentTimeMillis()
            val zone = ZoneId.systemDefault()
            val today = LocalDate.now()
            for (i in 0..DAYS_AHEAD) {
                val day = today.plusDays(i)
                val key = Repo.dayKey(day)
                val snap = Repo.read(user.uid, key) ?: continue
                val timed = mutableListOf<Triple<LocalTime, String, String>>() // 시간, 내용, 섹션
                for (kind in listOf("must", "want")) {
                    for (m in Repo.rawList(snap, kind)) {
                        if (m["done"] == true) continue
                        val t = m["t"] as? String ?: continue
                        val id = m["id"]?.toString() ?: continue
                        val time = (m["time"] as? String)?.let { runCatching { LocalTime.parse(it) }.getOrNull() } ?: continue
                        timed += Triple(time, t, kind)
                        val at = LocalDateTime.of(day, time).minusMinutes(BEFORE_MIN).atZone(zone).toInstant().toEpochMilli()
                        if (at > now) {
                            wanted += Alarm(
                                "$key|$kind|$id|pre", at,
                                "5분 뒤 · $t",
                                "${time} · ${if (kind == "must") "해야 할 일" else "하고 싶은 일"}",
                                key, kind, id,
                            )
                        }
                    }
                }
                if (timed.isNotEmpty()) {
                    val at = LocalDateTime.of(day, LocalTime.of(MORNING_HOUR, 0)).atZone(zone).toInstant().toEpochMilli()
                    if (at > now) {
                        val lines = timed.sortedBy { it.first }.joinToString("\n") { "${it.first} ${it.second}" }
                        wanted += Alarm("$key|morning", at, "오늘 알림 받을 할 일 ${timed.size}개", lines, key, "", "")
                    }
                }
            }
        }
        apply(c, wanted)
    }

    private fun intentFor(c: Context, id: String) =
        Intent(c, ReminderReceiver::class.java).setData(Uri.parse("duet://alarm/" + Uri.encode(id)))

    /** 새 목록대로 예약하고, 없어진 예약은 취소 */
    private fun apply(c: Context, wanted: List<Alarm>) {
        val am = c.getSystemService(AlarmManager::class.java) ?: return
        val old = prefs(c).getStringSet("ids", emptySet()) ?: emptySet()
        val newIds = wanted.map { it.id }.toSet()
        for (id in old - newIds) {
            PendingIntent.getBroadcast(c, 0, intentFor(c, id), PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE)
                ?.let { am.cancel(it); it.cancel() }
        }
        for (a in wanted) {
            val i = intentFor(c, a.id)
                .putExtra("title", a.title).putExtra("text", a.text)
                .putExtra("key", a.key).putExtra("kind", a.kind).putExtra("itemId", a.itemId)
            val pi = PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            val exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
            if (exact) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, a.at, pi)
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, a.at, pi)
        }
        val next = wanted.minByOrNull { it.at }
        prefs(c).edit().putStringSet("ids", newIds)
            .putLong("lastSync", System.currentTimeMillis()).putInt("count", wanted.size)
            .putLong("nextAt", next?.at ?: 0L).putString("nextTitle", next?.title ?: "")
            .apply()
    }

    fun exactAllowed(c: Context): Boolean {
        val am = c.getSystemService(AlarmManager::class.java) ?: return false
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S || am.canScheduleExactAlarms()
    }

    /** 설정 화면에 보여줄 상태 */
    fun status(c: Context): String {
        val p = prefs(c)
        val fmt = java.text.SimpleDateFormat("M/d HH:mm:ss", java.util.Locale.KOREA)
        val last = p.getLong("lastSync", 0L)
        val nextAt = p.getLong("nextAt", 0L)
        return buildString {
            append("· 로그인: ").append(FirebaseAuth.getInstance().currentUser?.email ?: "안 됨 (위에서 로그인)").append('\n')
            append("· 알림 권한: ").append(if (canNotify(c)) "허용됨" else "꺼짐 → 아래 버튼으로 허용").append('\n')
            append("· 정확한 시간 알림: ").append(if (exactAllowed(c)) "가능" else "불가 → 설정에서 '알람 및 리마인더' 허용").append('\n')
            append("· 마지막 예약: ").append(if (last > 0) fmt.format(java.util.Date(last)) else "아직 없음").append('\n')
            append("· 예약된 알림: ").append(p.getInt("count", 0)).append("개")
            if (nextAt > 0) append("\n· 다음 알림: ").append(fmt.format(java.util.Date(nextAt))).append(" ").append(p.getString("nextTitle", ""))
        }
    }

    /** 테스트: 10초 뒤 알림 (예약 경로 그대로) */
    fun test(c: Context) {
        val am = c.getSystemService(AlarmManager::class.java) ?: return
        val i = intentFor(c, "test").putExtra("title", "Duet 테스트 알림").putExtra("text", "알림이 잘 와요")
        val pi = PendingIntent.getBroadcast(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val at = System.currentTimeMillis() + 10_000
        if (exactAllowed(c)) am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
        else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi)
    }

    fun canNotify(c: Context) = Build.VERSION.SDK_INT < 33 ||
        c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun show(c: Context, id: String, title: String, text: String) {
        if (!canNotify(c)) return
        ensureChannel(c)
        val open = PendingIntent.getActivity(
            c, id.hashCode(), webIntent(), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val n = Notification.Builder(c, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(title)
            .setContentText(text.lineSequence().firstOrNull() ?: text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        c.getSystemService(NotificationManager::class.java)?.notify(id.hashCode(), n)
    }
}

class ReminderSyncWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        try { Reminders.sync(applicationContext) } catch (e: Exception) { return Result.retry() }
        return Result.success()
    }
}

/** 예약 시간이 되면: 그 사이 완료했으면 건너뛰고, 아니면 알림 */
class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val id = intent.data?.lastPathSegment ?: return
        val title = intent.getStringExtra("title") ?: return
        val text = intent.getStringExtra("text") ?: ""
        val key = intent.getStringExtra("key") ?: ""
        val kind = intent.getStringExtra("kind") ?: ""
        val itemId = intent.getStringExtra("itemId") ?: ""
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                var skip = false
                val uid = FirebaseAuth.getInstance().currentUser?.uid
                if (uid != null && itemId.isNotEmpty()) {
                    val snap = withTimeoutOrNull(4000) {
                        try {
                            FirebaseFirestore.getInstance().collection("users").document(uid)
                                .collection("periods").document(key).get(Source.CACHE).await()
                        } catch (e: Exception) { null }
                    }
                    val item = Repo.rawList(snap, kind).firstOrNull { it["id"]?.toString() == itemId }
                    if (snap != null && (item == null || item["done"] == true)) skip = true
                }
                if (!skip) Reminders.show(context, id, title, text)
            } finally {
                pending.finish()
            }
        }
    }
}

/** 폰을 다시 켜면 예약이 지워지므로 다시 예약 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            Reminders.syncSoon(context)
        }
    }
}
