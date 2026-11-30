package io.github.slowcosmos.duet

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.CheckBox
import androidx.glance.appwidget.CheckboxDefaults
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.background
import androidx.glance.color.ColorProvider as DayNight
import androidx.glance.unit.ColorProvider
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle

// 펄·무채색 테마 (웹앱과 같은 톤)
private val Bg = DayNight(day = Color(0xFFF7F6F4), night = Color(0xFF1B1B1E))
private val Card = DayNight(day = Color(0xFFFFFFFF), night = Color(0xFF26262A))
private val Ink = DayNight(day = Color(0xFF1C1C1F), night = Color(0xFFEDEDEE))
private val Mute = DayNight(day = Color(0xFF8A8880), night = Color(0xFF9A9CA4))
private val MustC = DayNight(day = Color(0xFF3A3A3E), night = Color(0xFFE9E7E4))
private val WantC = DayNight(day = Color(0xFFB3ADA6), night = Color(0xFF8F8A84))

private val KeyP = ActionParameters.Key<String>("key")
private val KindP = ActionParameters.Key<String>("kind")
private val IdP = ActionParameters.Key<String>("id")

class DuetWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val data = try { Repo.load() } catch (e: Exception) { WidgetData(signedIn = true, error = "불러오지 못했어요") }
        provideContent { Content(data) }
    }
}

class DuetWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = DuetWidget()
}

class ToggleAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val key = parameters[KeyP] ?: return
        val kind = parameters[KindP] ?: return
        val id = parameters[IdP] ?: return
        Repo.toggle(key, kind, id)
        DuetWidget().updateAll(context)
    }
}

class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        DuetWidget().updateAll(context)
    }
}

private fun openWeb() = actionStartActivity(
    Intent(Intent.ACTION_VIEW, Uri.parse(WEB_URL)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
)

@Composable
private fun Content(data: WidgetData) {
    Column(
        modifier = GlanceModifier.fillMaxSize().background(Bg).cornerRadius(20.dp).padding(12.dp)
    ) {
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Duet",
                style = TextStyle(color = Ink, fontSize = 16.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier.clickable(openWeb()),
            )
            Spacer(GlanceModifier.width(6.dp))
            Text(data.dateLabel, style = TextStyle(color = Mute, fontSize = 12.sp), modifier = GlanceModifier.defaultWeight())
            Text(
                "↻",
                style = TextStyle(color = Mute, fontSize = 18.sp),
                modifier = GlanceModifier.padding(horizontal = 6.dp).clickable(actionRunCallback<RefreshAction>()),
            )
        }
        Spacer(GlanceModifier.height(6.dp))

        if (!data.signedIn) {
            Message("Duet 앱을 열어 Google로 로그인해 주세요", openApp = true)
            return@Column
        }
        if (data.error != null) {
            Message(data.error, openApp = false)
            return@Column
        }

        LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
            listOfNotNull(data.today?.let { "오늘" to it }, data.week?.let { "이번 주" to it }).forEach { (title, p) ->
                item { SectionTitle(title) }
                item { KindTitle("해야 할 일", p.must, MustC) }
                if (p.must.isEmpty()) item { Empty() }
                p.must.forEach { it2 -> item { ItemRow(p.key, "must", it2, MustC) } }
                item { KindTitle("하고 싶은 일", p.want, WantC) }
                if (p.want.isEmpty()) item { Empty() }
                p.want.forEach { it2 -> item { ItemRow(p.key, "want", it2, WantC) } }
            }
        }
    }
}

@Composable
private fun Message(text: String, openApp: Boolean) {
    Box(
        modifier = GlanceModifier.fillMaxSize().clickable(
            if (openApp) actionStartActivity<MainActivity>() else actionRunCallback<RefreshAction>()
        ),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(color = Mute, fontSize = 13.sp))
    }
}

@Composable
private fun SectionTitle(title: String) {
    Text(
        title,
        style = TextStyle(color = Ink, fontSize = 14.sp, fontWeight = FontWeight.Bold),
        modifier = GlanceModifier.padding(top = 6.dp, bottom = 2.dp).clickable(openWeb()),
    )
}

@Composable
private fun KindTitle(label: String, items: List<Item>, color: ColorProvider) {
    val left = items.count { !it.done }
    Row(modifier = GlanceModifier.fillMaxWidth().padding(top = 4.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(label, style = TextStyle(color = color, fontSize = 12.sp, fontWeight = FontWeight.Bold))
        Spacer(GlanceModifier.width(6.dp))
        if (items.isNotEmpty()) Text("${items.size}개 · 남은 일 $left", style = TextStyle(color = Mute, fontSize = 11.sp))
    }
}

@Composable
private fun Empty() {
    Text("비어 있어요", style = TextStyle(color = Mute, fontSize = 12.sp), modifier = GlanceModifier.padding(start = 4.dp, bottom = 2.dp))
}

@Composable
private fun ItemRow(key: String, kind: String, item: Item, color: ColorProvider) {
    Column(modifier = GlanceModifier.fillMaxWidth().padding(vertical = 2.dp)) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().background(Card).cornerRadius(10.dp).padding(horizontal = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CheckBox(
                checked = item.done,
                onCheckedChange = actionRunCallback<ToggleAction>(
                    actionParametersOf(KeyP to key, KindP to kind, IdP to item.id)
                ),
                text = item.text,
                style = TextStyle(
                    color = if (item.done) Mute else Ink,
                    fontSize = 13.sp,
                    textDecoration = if (item.done) TextDecoration.LineThrough else TextDecoration.None,
                ),
                colors = CheckboxDefaults.colors(checkedColor = color, uncheckedColor = Mute),
                maxLines = 2,
                modifier = GlanceModifier.defaultWeight(),
            )
            if (item.subTotal > 0) {
                Text(
                    "${item.subDone}/${item.subTotal}",
                    style = TextStyle(color = Mute, fontSize = 11.sp),
                    modifier = GlanceModifier.padding(end = 6.dp),
                )
            }
        }
    }
}
