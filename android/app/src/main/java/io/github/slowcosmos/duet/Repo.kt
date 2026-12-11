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

/** 웹앱과 같은 데이터 구조: users/{uid}/periods/{d-YYYY-MM-DD | w-월요일날짜} 문서의 must/want 배열 */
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

    fun dayKey(d: LocalDate = LocalDate.now()) = "d-$d"
    fun weekKey(d: LocalDate = LocalDate.now()) =
        "w-" + d.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))

    private fun periods(uid: String) =
        FirebaseFirestore.getInstance().collection("users").document(uid).collection("periods")

    /** 인터넷이 없으면 기기에 저장된 값으로 */
    suspend fun read(uid: String, key: String): DocumentSnapshot? {
        val ref = periods(uid).document(key)
        return withTimeoutOrNull(8000) {
            try { ref.get().await() } catch (e: Exception) { null }
        } ?: try { ref.get(Source.CACHE).await() } catch (e: Exception) { null }
    }

    @Suppress("UNCHECKED_CAST")
    fun rawList(snap: DocumentSnapshot?, kind: String): List<Map<String, Any?>> =
        (snap?.get(kind) as? List<*>)?.mapNotNull { it as? Map<String, Any?> } ?: emptyList()

    private fun toItems(raw: List<Map<String, Any?>>): List<Item> = raw.mapNotNull { m ->
        val text = m["t"] as? String ?: return@mapNotNull null
        val subs = (m["subs"] as? List<*>)?.mapNotNull { it as? Map<*, *> } ?: emptyList()
        Item(
            id = m["id"]?.toString() ?: return@mapNotNull null,
            text = text,
            done = m["done"] == true,
            subDone = subs.count { it["done"] == true },
            subTotal = subs.size,
        )
    }.sortedBy { it.done } // 웹앱처럼 완료한 항목은 아래로

    fun monthKey(d: LocalDate = LocalDate.now()) = "m-%04d-%02d".format(d.year, d.monthValue)

    fun keyFor(tab: String, d: LocalDate = LocalDate.now()) = when (tab) {
        "w" -> weekKey(d); "m" -> monthKey(d); else -> dayKey(d)
    }

    fun labelFor(tab: String, d: LocalDate = LocalDate.now()): String = when (tab) {
        "w" -> {
            val a = d.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)); val b = a.plusDays(6)
            "${a.monthValue}/${a.dayOfMonth} – ${b.monthValue}/${b.dayOfMonth}"
        }
        "m" -> "${d.year}년 ${d.monthValue}월"
        "mshort" -> "${d.monthValue}월"
        else -> "${d.monthValue}/${d.dayOfMonth} (${DAYS[d.dayOfWeek.value - 1]})"
    }

    suspend fun load(tab: String): WidgetData {
        val user = FirebaseAuth.getInstance().currentUser ?: return WidgetData(signedIn = false)
        val now = LocalDate.now()
        if (tab == "a") {
            val names = mapOf("d" to "Day", "w" to "Week", "m" to "Month")
            // 이번 주 Day(월~일) 중 적은 게 있는 날 + 오늘, 그리고 Week, Month
            val weekStart = now.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
            // 이번 주 Day는 한 목록으로 합치고 항목마다 날짜 표시
            val must = mutableListOf<Item>(); val want = mutableListOf<Item>()
            for (d in (0L..6L).map { weekStart.plusDays(it) }) {
                val k = dayKey(d); val snap = read(user.uid, k)
                val tag = if (d == now) "오늘" else "${d.monthValue}/${d.dayOfMonth} (${DAYS[d.dayOfWeek.value - 1]})"
                must += toItems(rawList(snap, "must")).map { it.copy(key = k, tag = tag) }
                want += toItems(rawList(snap, "want")).map { it.copy(key = k, tag = tag) }
            }
            val dayGroups = listOf(Group("Day", "", Period("dweek", must.sortedBy { it.done }, want.sortedBy { it.done })))
            val groups = dayGroups + listOf("w", "m").map { u ->
                val k = keyFor(u, now); val snap = read(user.uid, k)
                Group(names[u]!!, labelFor(u, now), Period(k, toItems(rawList(snap, "must")), toItems(rawList(snap, "want"))))
            }
            return WidgetData(signedIn = true, groups = groups, label = labelFor("d", now))
        }
        val key = keyFor(tab, now)
        val snap = read(user.uid, key)
        return WidgetData(
            signedIn = true,
            period = Period(key, toItems(rawList(snap, "must")), toItems(rawList(snap, "want"))),
            label = labelFor(tab, now),
        )
    }

    /** 새 할 일 추가 (웹앱과 같은 모양의 항목) */
    suspend fun add(key: String, kind: String, text: String): Boolean {
        val user = FirebaseAuth.getInstance().currentUser ?: return false
        val ref = periods(user.uid).document(key)
        val snap = read(user.uid, key)
        val id = java.lang.Long.toString(System.currentTimeMillis(), 36) + (1..5).map { "abcdefghijklmnopqrstuvwxyz0123456789".random() }.joinToString("")
        val item = mapOf("id" to id, "t" to text.take(300), "done" to false, "fold" to false, "subs" to emptyList<Any>())
        val list = rawList(snap, kind) + item
        val write = ref.set(mapOf(kind to list, "updated" to FieldValue.serverTimestamp()), SetOptions.merge())
        withTimeoutOrNull(3000) { try { write.await() } catch (e: Exception) { } } // 오프라인이면 기기에 먼저 저장
        return true
    }

    /** 체크 토글: 웹앱과 같은 규칙 (상위 완료 → 하위도 모두 완료) */
    suspend fun toggle(key: String, kind: String, id: String) {
        val user = FirebaseAuth.getInstance().currentUser ?: return
        val ref = periods(user.uid).document(key)
        val snap = read(user.uid, key) ?: return
        val list = rawList(snap, kind).map { m ->
            if (m["id"]?.toString() != id) return@map m
            val done = m["done"] != true
            val subs = (m["subs"] as? List<*>)?.mapNotNull { it as? Map<*, *> } ?: emptyList()
            val newSubs = if (done) subs.map { s -> s.toMutableMap().apply { put("done", true) } } else subs
            m.toMutableMap().apply { put("done", done); put("subs", newSubs) }
        }
        val write = ref.set(
            mapOf(kind to list, "updated" to FieldValue.serverTimestamp()),
            SetOptions.merge(),
        )
        // 오프라인이면 기기에 먼저 저장되고 연결되면 자동으로 올라감 → 오래 기다리지 않음
        withTimeoutOrNull(3000) { try { write.await() } catch (e: Exception) { } }
    }
}
