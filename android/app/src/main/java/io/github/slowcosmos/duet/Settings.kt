package io.github.slowcosmos.duet

import android.content.Context
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.state.updateAppWidgetState

/** 앱 화면에서 고르는 위젯 설정 (모든 위젯에 공통) */
object Settings {
    val ALL = listOf("a", "d", "w", "m")
    val NAMES = mapOf("a" to "All", "d" to "Day", "w" to "Week", "m" to "Month")

    private fun p(c: Context) = c.getSharedPreferences("duet_widget", Context.MODE_PRIVATE)

    /** 위젯 위쪽 탭에 보여줄 보기 (기본: Day, Week) */
    fun isOn(c: Context, v: String) = p(c).getBoolean("view_$v", true)
    fun views(c: Context): List<String> = ALL.filter { isOn(c, it) }.ifEmpty { listOf("a") }

    fun setView(c: Context, v: String, on: Boolean) = p(c).edit().putBoolean("view_$v", on).apply()

    /** 위젯에 보여줄 탭: 개인(personal) / 업무(work) */
    fun space(c: Context) = if (p(c).getString("space", "personal") == "work") "work" else "personal"
    fun setSpace(c: Context, v: String) = p(c).edit().putString("space", v).apply()

    /** 눌러야 보이게 가리기 */
    fun hide(c: Context) = p(c).getBoolean("hide", false)
    fun setHide(c: Context, on: Boolean) = p(c).edit().putBoolean("hide", on).apply()
}

/** 위젯마다 따로 기억하는 상태 */
val TabKey = stringPreferencesKey("tab")
val RevealKey = longPreferencesKey("revealUntil")
val VerKey = longPreferencesKey("ver")
val DataKey = stringPreferencesKey("data")
val SpaceKey = stringPreferencesKey("space")

/** 모든 위젯을 다시 불러오기 (설정 변경, 로그인, 체크 후) */
suspend fun refreshAllWidgets(c: Context) {
    val ids = GlanceAppWidgetManager(c).getGlanceIds(DuetWidget::class.java)
    for (id in ids) reloadWidget(c, id)
}
