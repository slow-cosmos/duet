package io.github.slowcosmos.duet

import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.SetOptions
import com.google.firebase.firestore.Source
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withTimeoutOrNull
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters

const val WEB_URL = "https://slow-cosmos.github.io/duet/"

/** 웹앱과 같은 데이터: 할 일 하나 = 문서 하나 (users/{uid}/items/{id}: space, key, kind, order, t, done, subs, time) */
data class Item(val id: String, val text: String, val done: Boolean, val subDone: Int, val subTotal: Int, val key: String = "", val tag: String = "")

data class Period(val key: String, val must: List<Item>, val want: List<Item>)

/** All 보기의 묶음 (Day/Week/Month) */
data class Group(val name: String, val label: String, val period: Period)

data class WidgetData(
    val signedIn: Boolean,
    val period: Period? = null,
    val groups: List<Group> = emptyList(),
    val label: String = "",
    val error: String? = null,
)

object Repo {
    private val DAYS = listOf("월", "화", "수", "목", "금", "토", "일")

    /** 서버에 저장된 할 일 하나 */
    data class Raw(
        val id: String, val key: String, val kind: String, val space: String, val order: Double,
        val t: String, val done: Boolean, val time: String?, val subs: List<Map<*, *>>,
    )

    fun dayKey(d: LocalDate = LocalDate.now()) = "d-$d"
    fun weekKey(d: LocalDate = LocalDate.now()) =
        "w-" + d.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
    fun monthKey(d: LocalDate = LocalDate.now()) = "m-%04d-%02d".format(d.year, d.monthValue)

    private fun items(uid: String) =
        FirebaseFirestore.getInstance().collection("users").document(uid).collection("items")

    private fun toRaw(d: DocumentSnapshot): Raw? {
        val t = d.getString("t") ?: return null
        val key = d.getString("key") ?: return null
        return Raw(
            id = d.id, key = key,
            kind = if (d.getString("kind") == "want") "want" else "must",
            space = if (d.getString("space") == "work") "work" else "personal",
            order = (d.get("order") as? Number)?.toDouble() ?: 0.0,
            t = t, done = d.getBoolean("done") == true,
            time = d.getString("time")?.takeIf { Regex("^\\d\\d:\\d\\d$").matches(it) },
            subs = (d.get("subs") as? List<*>)?.mapNotNull { it as? Map<*, *> } ?: emptyList(),
        )
    }

    /** 여러 기간(key)의 할 일을 한 번에. 인터넷이 없으면 기기에 저장된 값으로 */
    suspend fun readKeys(uid: String, keys: List<String>): List<Raw> {
        if (keys.isEmpty()) return emptyList()
        val q = items(uid).whereIn("key", keys.distinct().take(30))
        val snap = withTimeoutOrNull(8000) { try { q.get().await() } catch (e: Exception) { null } }
            ?: try { q.get(Source.CACHE).await() } catch (e: Exception) { null }
        return snap?.documents?.mapNotNull { toRaw(it) } ?: emptyList()
    }

    /** 모든 할 일 (All 보기용) */
    suspend fun readAll(uid: String): List<Raw> {
        val q = items(uid)
        val snap = withTimeoutOrNull(8000) { try { q.get().await() } catch (e: Exception) { null } }
            ?: try { q.get(Source.CACHE).await() } catch (e: Exception) { null }
        return snap?.documents?.mapNotNull { toRaw(it) } ?: emptyList()
    }

    /** All 보기 날짜 표시: 오늘/이번 주/이번 달, 다른 해면 연도도 */
    fun allTag(k: String, now: LocalDate = LocalDate.now()): String = try {
        when (k[0]) {
            'd' -> { val d = LocalDate.parse(k.substring(2)); if (d == now) "오늘" else yr(d.year, now) + "${d.monthValue}/${d.dayOfMonth} (${DAYS[d.dayOfWeek.value - 1]})" }
            'w' -> { val a = LocalDate.parse(k.substring(2)); val b = a.plusDays(6)
                if (k == weekKey(now)) "이번 주" else yr(a.year, now) + "${a.monthValue}/${a.dayOfMonth}–" + (if (b.monthValue == a.monthValue) "${b.dayOfMonth}" else "${b.monthValue}/${b.dayOfMonth}") }
            else -> { val y = k.substring(2, 6).toInt(); val m = k.substring(7, 9).toInt(); if (k == monthKey(now)) "이번 달" else yr(y, now) + "${m}월" }
        }
    } catch (e: Exception) { "" }
    private fun yr(y: Int, now: LocalDate) = if (y != now.year) "'" + (y % 100).toString().padStart(2, '0') + " " else ""

    suspend fun readItem(uid: String, id: String, cacheOnly: Boolean = false): Raw? {
        val ref = items(uid).document(id)
        val snap = if (cacheOnly) null else withTimeoutOrNull(6000) { try { ref.get().await() } catch (e: Exception) { null } }
        return (snap ?: try { ref.get(Source.CACHE).await() } catch (e: Exception) { null })?.let { if (it.exists()) toRaw(it) else null }
    }

    private fun toItem(r: Raw, tag: String = "") =
        Item(r.id, r.t, r.done, r.subs.count { it["done"] == true }, r.subs.size, r.key, tag)

    /** 웹앱과 같은 순서(저장된 순서), 완료한 항목은 아래로 */
    private fun listFor(raws: List<Raw>, key: String, kind: String, tag: String = "") =
        raws.filter { it.key == key && it.kind == kind }
            .sortedWith(compareBy<Raw>({ it.order }, { it.id }))
            .map { toItem(it, tag) }.sortedBy { it.done }

    fun keyFor(tab: String, d: LocalDate = LocalDate.now()) = when (tab) {
        "w" -> weekKey(d); "m" -> monthKey(d); else -> dayKey(d)
    }

    fun labelFor(tab: String, d: LocalDate = LocalDate.now()): String = when (tab) {
        "w" -> {
            val a = d.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)); val b = a.plusDays(6)
            "${a.monthValue}/${a.dayOfMonth} – ${b.monthValue}/${b.dayOfMonth}"
        }
        "m" -> "${d.year}년 ${d.monthValue}월"
        else -> "${d.monthValue}/${d.dayOfMonth} (${DAYS[d.dayOfWeek.value - 1]})"
    }

    suspend fun load(tab: String, space: String): WidgetData {
        val user = FirebaseAuth.getInstance().currentUser ?: return WidgetData(signedIn = false)
        val now = LocalDate.now()
        val suffix = ""
        if (tab == "a") {
            // 날짜·연도 상관없이 전부: Day·Week·Month 각각 한 목록, 항목마다 날짜 표시
            val raws = readAll(user.uid).filter { it.space == space }
            fun kind(k: String) = k.firstOrNull() ?: ' '
            val keys = (raws.map { it.key } + listOf(dayKey(now), weekKey(now), monthKey(now)))
                .filter { Regex("^[dwm]-\\d{4}-\\d\\d").containsMatchIn(it) }.distinct().sorted()
            // 남은 일은 Day·Week·Month로, 완료한 일은 맨 아래 '완료'에 따로
            val doneMust = mutableListOf<Item>(); val doneWant = mutableListOf<Item>()
            val groups = listOf('d' to "Day", 'w' to "Week", 'm' to "Month").map { (c, name) ->
                val ks = keys.filter { kind(it) == c }
                val must = mutableListOf<Item>(); val want = mutableListOf<Item>()
                for (k in ks) {
                    val tag = allTag(k, now)
                    listFor(raws, k, "must", tag).partition { it.done }.let { (d, n) -> doneMust += d; must += n }
                    listFor(raws, k, "want", tag).partition { it.done }.let { (d, n) -> doneWant += d; want += n }
                }
                Group(name, "", Period(c + "all", must, want))
            } + Group("완료", "", Period("xdone", doneMust, doneWant))
            return WidgetData(signedIn = true, groups = groups, label = labelFor("d", now) + suffix)
        }
        val key = keyFor(tab, now)
        val raws = readKeys(user.uid, listOf(key)).filter { it.space == space }
        return WidgetData(
            signedIn = true,
            period = Period(key, listFor(raws, key, "must"), listFor(raws, key, "want")),
            label = labelFor(tab, now) + suffix,
        )
    }

    private fun newId() = java.lang.Long.toString(System.currentTimeMillis(), 36) +
        (1..5).map { "abcdefghijklmnopqrstuvwxyz0123456789".random() }.joinToString("")

    /** 새 할 일 추가: 문서 하나만 새로 씀 → 다른 기기의 변경과 부딪히지 않음 */
    suspend fun add(key: String, kind: String, text: String, space: String): Boolean {
        val user = FirebaseAuth.getInstance().currentUser ?: return false
        val first = readKeys(user.uid, listOf(key)).filter { it.kind == kind && it.space == space }.minOfOrNull { it.order } ?: 1.0 // 새 할 일은 맨 위로
        val write = items(user.uid).document(newId()).set(mapOf(
            "space" to space, "key" to key, "kind" to kind, "order" to (first - 1),
            "t" to text.take(300), "done" to false, "fold" to false, "subs" to emptyList<Any>(), "time" to null,
            "created" to System.currentTimeMillis(), "updated" to FieldValue.serverTimestamp(),
        ))
        withTimeoutOrNull(3000) { try { write.await() } catch (e: Exception) { } } // 오프라인이면 기기에 먼저 저장
        return true
    }

    /** 체크 토글: 그 할 일의 done·subs 칸만 바꿈 (상위 완료 → 하위도 모두 완료) */
    suspend fun toggle(id: String) {
        val user = FirebaseAuth.getInstance().currentUser ?: return
        val r = readItem(user.uid, id, cacheOnly = true) ?: readItem(user.uid, id) ?: return // 기기에 있는 값 먼저 → 빠르게
        val done = !r.done
        val subs = if (done) r.subs.map { s -> s.toMutableMap().apply { put("done", true) } } else r.subs
        val write = items(user.uid).document(id).set(
            mapOf("done" to done, "subs" to subs, "updated" to FieldValue.serverTimestamp()), SetOptions.merge(),
        )
        withTimeoutOrNull(3000) { try { write.await() } catch (e: Exception) { } }
    }
}
