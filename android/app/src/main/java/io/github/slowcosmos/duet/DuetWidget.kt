package io.github.slowcosmos.duet

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.CheckBox
import androidx.glance.appwidget.CheckboxDefaults
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.color.ColorProvider as DayNight
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

// 펄·무채색 테마 (웹앱과 같은 톤)
private val Bg = DayNight(day = Color(0xFFF7F6F4), night = Color(0xFF1B1B1E))
private val Card = DayNight(day = Color(0xFFFFFFFF), night = Color(0xFF26262A))
private val Ink = DayNight(day = Color(0xFF1C1C1F), night = Color(0xFFEDEDEE))
private val OnInk = DayNight(day = Color(0xFFFFFFFF), night = Color(0xFF1C1C1F))
private val Mute = DayNight(day = Color(0xFF8A8880), night = Color(0xFF9A9CA4))
private val Chip = DayNight(day = Color(0xFFECEAE6), night = Color(0xFF2E2E33))
private val MustC = DayNight(day = Color(0xFF3A3A3E), night = Color(0xFFE9E7E4))
private val WantC = DayNight(day = Color(0xFFB3ADA6), night = Color(0xFF8F8A84))

private val KeyP = ActionParameters.Key<String>("key")
private val KindP = ActionParameters.Key<String>("kind")
private val IdP = ActionParameters.Key<String>("id")
private val TabP = ActionParameters.Key<String>("tab")

/** 눌러서 본 뒤 다시 가려지기까지 */
private const val REVEAL_MS = 60_000L

class DuetWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        provideContent {
            val prefs = currentState<Preferences>()
            val ctx = LocalContext.current
            val views = Settings.views(ctx)
            val tab = prefs[TabKey]?.takeIf { it in views } ?: views.first()
            val ver = prefs[VerKey] ?: 0L
            val hideOn = Settings.hide(ctx)
            val hidden = hideOn && (prefs[RevealKey] ?: 0L) < System.currentTimeMillis()

            var data by remember { mutableStateOf<WidgetData?>(null) }
            LaunchedEffect(tab, ver) {
                data = try { Repo.load(tab) } catch (e: Exception) { WidgetData(signedIn = true, error = "불러오지 못했어요") }
            }
            Content(views, tab, hidden, hideOn, data)
        }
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
        refreshAllWidgets(context)
    }
}

class RefreshAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        refreshAllWidgets(context)
    }
}

class TabAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val tab = parameters[TabP] ?: return
        updateAppWidgetState(context, glanceId) { it[TabKey] = tab }
        DuetWidget().update(context, glanceId)
    }
}

/** 가린 상태에서 누르면 잠깐 보여주고, 1분 뒤 다시 가림 */
class RevealAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, glanceId) {
            it[RevealKey] = System.currentTimeMillis() + REVEAL_MS
            it[VerKey] = System.currentTimeMillis()
        }
        DuetWidget().update(context, glanceId)
        WorkManager.getInstance(context).enqueueUniqueWork(
            "duet-hide",
            ExistingWorkPolicy.REPLACE,
            OneTimeWorkRequestBuilder<HideWorker>().setInitialDelay(REVEAL_MS + 1000, TimeUnit.MILLISECONDS).build(),
        )
    }
}

class HideAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, glanceId) { it[RevealKey] = 0L }
        DuetWidget().update(context, glanceId)
    }
}

class HideWorker(ctx: Context, params: WorkerParameters) : CoroutineWorker(ctx, params) {
    override suspend fun doWork(): Result {
        val ids = GlanceAppWidgetManager(applicationContext).getGlanceIds(DuetWidget::class.java)
        for (id in ids) {
            updateAppWidgetState(applicationContext, id) { it[RevealKey] = 0L }
            DuetWidget().update(applicationContext, id)
        }
        return Result.success()
    }
}

/** 위젯을 누르면 Duet 앱(전체 화면 웹앱)으로 */
private fun openWeb() = actionStartActivity(webIntent())

fun webIntent(): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(WEB_URL))
    .setClassName("io.github.slowcosmos.duet", "com.google.androidbrowserhelper.trusted.LauncherActivity")
    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

@Composable
private fun Content(views: List<String>, tab: String, hidden: Boolean, hideOn: Boolean, data: WidgetData?) {
    Column(
        modifier = GlanceModifier.fillMaxSize().background(Bg).cornerRadius(20.dp).padding(12.dp)
    ) {
        // 위쪽: 이름 + Day/Week/Month 탭 + 가리기/새로고침
        Row(modifier = GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                "Duet",
                style = TextStyle(color = Ink, fontSize = 15.sp, fontWeight = FontWeight.Bold),
                modifier = GlanceModifier.padding(end = 8.dp).clickable(openWeb()),
            )
            if (views.size > 1) {
                views.forEach { v -> TabChip(v, v == tab) }
            }
            Spacer(GlanceModifier.defaultWeight())
            if (hideOn && !hidden) {
                Text(
                    "가리기",
                    style = TextStyle(color = Mute, fontSize = 11.sp),
                    modifier = GlanceModifier.padding(horizontal = 6.dp, vertical = 4.dp).clickable(actionRunCallback<HideAction>()),
                )
            }
            Text(
                "↻",
                style = TextStyle(color = Mute, fontSize = 17.sp),
                modifier = GlanceModifier.padding(horizontal = 6.dp).clickable(actionRunCallback<RefreshAction>()),
            )
        }

        val d = data
        when {
            d == null -> Message("불러오는 중…", actionRunCallback<RefreshAction>())
            !d.signedIn -> Message("Duet 앱을 열어 Google로 로그인해 주세요", actionStartActivity<MainActivity>())
            d.error != null -> Message(d.error, actionRunCallback<RefreshAction>())
            hidden -> Message("눌러서 보기", actionRunCallback<RevealAction>(), covered = true)
            else -> Body(d)
        }
    }
}

@Composable
private fun TabChip(v: String, selected: Boolean) {
    Box(
        modifier = GlanceModifier
            .padding(end = 4.dp)
            .clickable(actionRunCallback<TabAction>(actionParametersOf(TabP to v))),
    ) {
        Text(
            Settings.NAMES[v] ?: v,
            style = TextStyle(
                color = if (selected) OnInk else Mute,
                fontSize = 11.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            ),
            modifier = GlanceModifier
                .background(if (selected) Ink else Chip)
                .cornerRadius(10.dp)
                .padding(horizontal = 8.dp, vertical = 4.dp),
        )
    }
}

@Composable
private fun Message(text: String, action: Action, covered: Boolean = false) {
    Box(
        modifier = GlanceModifier.fillMaxSize().padding(top = 8.dp).clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = if (covered) GlanceModifier.fillMaxSize().background(Chip).cornerRadius(14.dp) else GlanceModifier.fillMaxSize(),
            contentAlignment = Alignment.Center,
        ) {
            Text(text, style = TextStyle(color = Mute, fontSize = 13.sp, fontWeight = if (covered) FontWeight.Medium else FontWeight.Normal))
        }
    }
}

@Composable
private fun Body(data: WidgetData) {
    val p = data.period ?: return
    Column(modifier = GlanceModifier.fillMaxSize()) {
        Text(
            data.label,
            style = TextStyle(color = Mute, fontSize = 12.sp),
            modifier = GlanceModifier.padding(top = 6.dp, bottom = 2.dp).clickable(openWeb()),
        )
        LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
            item { KindTitle("해야 할 일", p.must, MustC) }
            if (p.must.isEmpty()) item { Empty() }
            p.must.forEach { it2 -> item { ItemRow(p.key, "must", it2, MustC) } }
            item { KindTitle("하고 싶은 일", p.want, WantC) }
            if (p.want.isEmpty()) item { Empty() }
            p.want.forEach { it2 -> item { ItemRow(p.key, "want", it2, WantC) } }
        }
    }
}

@Composable
private fun KindTitle(label: String, items: List<Item>, color: ColorProvider) {
    val left = items.count { !it.done }
    Row(modifier = GlanceModifier.fillMaxWidth().padding(top = 6.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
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
