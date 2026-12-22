package io.github.slowcosmos.duet

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.Preferences
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.Image
import androidx.glance.ImageProvider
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
import androidx.glance.appwidget.state.getAppWidgetState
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
import androidx.glance.layout.height
import androidx.glance.layout.size
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import androidx.glance.unit.ColorProvider
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

// 웹앱과 같은 펄·무채색 테마
private val Bg = DayNight(day = Color(0xFFFFFFFF), night = Color(0xFF121316))
private val Blur = DayNight(day = Color(0xFFDCDAD6), night = Color(0xFF3A3A40))
private val Paper = DayNight(day = Color(0xFFF4F4F2), night = Color(0xFF1D1E22))
private val Card = DayNight(day = Color(0xFFFFFFFF), night = Color(0xFF121316))
private val Ink = DayNight(day = Color(0xFF17181C), night = Color(0xFFEDEDEE))
private val Mute = DayNight(day = Color(0xFF6B6D75), night = Color(0xFF9A9CA4))
private val MustBg = DayNight(day = Color(0xFFECECEE), night = Color(0xFF232327))
private val WantBg = DayNight(day = Color(0xFFF4F0EB), night = Color(0xFF26231F))
private val MustC = DayNight(day = Color(0xFF3A3A3E), night = Color(0xFFE9E7E4))
private val WantC = DayNight(day = Color(0xFFB3ADA6), night = Color(0xFF8F8A84))
private val MustInk = DayNight(day = Color(0xFF2A2A2D), night = Color(0xFFF1EFEC))
private val WantInk = DayNight(day = Color(0xFF7D776F), night = Color(0xFFC9C3BB))

private val KeyP = ActionParameters.Key<String>("key")
private val KindP = ActionParameters.Key<String>("kind")
private val IdP = ActionParameters.Key<String>("id")
private val TabP = ActionParameters.Key<String>("tab")

/** 눌러서 본 뒤 다시 가려지기까지 */
private const val REVEAL_MS = 60_000L

// ---------- 데이터는 위젯 상태(JSON)에 저장 → 화면은 상태만 그림 ----------
private fun Item.json() = JSONObject().put("id", id).put("t", text).put("done", done).put("sd", subDone).put("st", subTotal).put("k", key).put("tg", tag)
private fun items(a: JSONArray?) = (0 until (a?.length() ?: 0)).map { i ->
    val o = a!!.getJSONObject(i)
    Item(o.getString("id"), o.getString("t"), o.optBoolean("done"), o.optInt("sd"), o.optInt("st"), o.optString("k"), o.optString("tg"))
}

private fun WidgetData.toJson(): String = JSONObject()
    .put("signedIn", signedIn)
    .put("label", label)
    .put("error", error ?: "")
    .put("key", period?.key ?: "")
    .put("must", JSONArray(period?.must?.map { it.json() } ?: emptyList<JSONObject>()))
    .put("want", JSONArray(period?.want?.map { it.json() } ?: emptyList<JSONObject>()))
    .put("groups", JSONArray(groups.map { g ->
        JSONObject().put("name", g.name).put("label", g.label).put("key", g.period.key)
            .put("must", JSONArray(g.period.must.map { it.json() })).put("want", JSONArray(g.period.want.map { it.json() }))
    }))
    .toString()

private fun parse(s: String?): WidgetData? = try {
    if (s == null) null else JSONObject(s).let { o ->
        WidgetData(
            signedIn = o.optBoolean("signedIn"),
            label = o.optString("label"),
            error = o.optString("error").ifEmpty { null },
            period = o.optString("key").ifEmpty { null }?.let { Period(it, items(o.optJSONArray("must")), items(o.optJSONArray("want"))) },
            groups = o.optJSONArray("groups")?.let { a -> (0 until a.length()).map { i ->
                val g = a.getJSONObject(i)
                Group(g.optString("name"), g.optString("label"), Period(g.optString("key"), items(g.optJSONArray("must")), items(g.optJSONArray("want"))))
            } } ?: emptyList(),
        )
    }
} catch (e: Exception) { null }

/** 선택한 탭의 데이터를 불러와 위젯 상태에 저장 */
suspend fun loadInto(c: Context, id: GlanceId) {
    Reminders.schedulePeriodic(c) // 위젯이 살아 있으면 알림 동기화도 계속
    val prefs = getAppWidgetState(c, PreferencesGlanceStateDefinition, id)
    val views = Settings.views(c)
    val tab = prefs[TabKey]?.takeIf { it in views } ?: views.first()
    val data = withTimeoutOrNull(15_000) {
        try { Repo.load(tab, Settings.space(c)) } catch (e: Exception) { WidgetData(signedIn = true, error = "불러오지 못했어요 · 눌러서 다시") }
    } ?: WidgetData(signedIn = true, error = "연결이 느려요 · 눌러서 다시")
    updateAppWidgetState(c, id) { it[DataKey] = data.toJson(); it[SpaceKey] = Settings.space(c) }
}

suspend fun reloadWidget(c: Context, id: GlanceId) {
    loadInto(c, id)
    DuetWidget().update(c, id)
}

class DuetWidget : GlanceAppWidget() {
    override val sizeMode = SizeMode.Exact
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        loadInto(context, id)
        provideContent {
            val prefs = currentState<Preferences>()
            val ctx = LocalContext.current
            val views = Settings.views(ctx)
            val tab = prefs[TabKey]?.takeIf { it in views } ?: views.first()
            val hideOn = Settings.hide(ctx)
            val hidden = hideOn && (prefs[RevealKey] ?: 0L) < System.currentTimeMillis()
            Content(views, tab, hidden, hideOn, parse(prefs[DataKey]), prefs[SpaceKey] ?: Settings.space(ctx))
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
        // 먼저 위젯 화면에서 바로 체크 표시 → 저장 → 서버 값으로 다시 맞춤
        val ids = GlanceAppWidgetManager(context).getGlanceIds(DuetWidget::class.java)
        for (gid in ids) {
            updateAppWidgetState(context, gid) { st -> parse(st[DataKey])?.let { st[DataKey] = flip(it, id).toJson() } }
            DuetWidget().update(context, gid)
        }
        Repo.toggle(id)
        refreshAllWidgets(context)
    }
}

private fun flip(d: WidgetData, id: String): WidgetData {
    fun f(l: List<Item>) = l.map { if (it.id == id) it.copy(done = !it.done, subDone = if (!it.done) it.subTotal else it.subDone) else it }
    fun p(x: Period?) = x?.let { Period(it.key, f(it.must), f(it.want)) }
    return d.copy(period = p(d.period), groups = d.groups.map { it.copy(period = p(it.period)!!) })
}

/** 위젯 제목 옆 개인/업무 버튼: 누를 때마다 바뀜 (빠른 추가도 이쪽으로) */
class SpaceAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val next = if (Settings.space(context) == "work") "personal" else "work"
        Settings.setSpace(context, next)
        // 버튼은 바로 바꾸고, 목록은 이어서 불러옴
        val ids = GlanceAppWidgetManager(context).getGlanceIds(DuetWidget::class.java)
        for (gid in ids) { updateAppWidgetState(context, gid) { it[SpaceKey] = next; it.remove(DataKey) }; DuetWidget().update(context, gid) }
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
        reloadWidget(context, glanceId)
    }
}

/** 가린 상태에서 누르면 잠깐 보여주고, 1분 뒤 다시 가림 */
class RevealAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, glanceId) { it[RevealKey] = System.currentTimeMillis() + REVEAL_MS }
        reloadWidget(context, glanceId)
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

// ---------- 화면 (웹앱 모양 그대로: 제목줄 · Day/Week/Month 탭 · 위아래 두 섹션) ----------
@Composable
private fun Content(views: List<String>, tab: String, hidden: Boolean, hideOn: Boolean, data: WidgetData?, space: String) {
    // 바깥 흰 판을 없애고(폰 런처가 바깥 모서리를 자기 곡선으로 깎기 때문),
    // 제목 카드·섹션을 모두 같은 16dp 모서리의 카드로 → 모든 테두리가 같은 모양
    Column(modifier = GlanceModifier.fillMaxSize().padding(6.dp).clickable(openWeb())) {
        Column(modifier = GlanceModifier.fillMaxWidth().background(Bg).cornerRadius(16.dp).padding(8.dp)) {
            Row(modifier = GlanceModifier.fillMaxWidth().padding(start = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("Duet", style = TextStyle(color = Ink, fontSize = 20.sp, fontWeight = FontWeight.Bold), modifier = GlanceModifier.clickable(openWeb()))
                Spacer(GlanceModifier.width(8.dp))
                SpaceSeg(space)
                Spacer(GlanceModifier.width(8.dp))
                Text(data?.label ?: "", style = TextStyle(color = Ink, fontSize = 15.sp, fontWeight = FontWeight.Medium), modifier = GlanceModifier.defaultWeight().clickable(openWeb()))
                if (hideOn && !hidden) {
                    CircleButton(R.drawable.ic_hide, "가리기", actionRunCallback<HideAction>())
                    Spacer(GlanceModifier.width(6.dp))
                }
                CircleButton(R.drawable.ic_add, "할 일 추가", actionStartActivity<QuickAddActivity>())
                Spacer(GlanceModifier.width(6.dp))
                CircleButton(R.drawable.ic_refresh, "새로고침", actionRunCallback<RefreshAction>())
            }
            if (views.size > 1) {
                Spacer(GlanceModifier.height(6.dp))
                Row(modifier = GlanceModifier.fillMaxWidth().background(Paper).cornerRadius(12.dp).padding(3.dp)) {
                    views.forEach { v -> TabSeg(v, v == tab) }
                }
            }
        }
        Spacer(GlanceModifier.height(6.dp))
        when {
            data == null -> Message("불러오는 중…", actionRunCallback<RefreshAction>())
            !data.signedIn -> Message("Duet 위젯 설정에서 Google로 로그인해 주세요", actionStartActivity<MainActivity>())
            data.error != null -> Message(data.error, actionRunCallback<RefreshAction>())
            hidden -> Hidden(data)
            else -> {
                val gs = if (data.groups.isNotEmpty()) data.groups
                    else data.period?.let { listOf(Group("", "", it)) } ?: emptyList()
                Section("해야 할 일", "must", gs, MustBg, MustInk, MustC)
                Spacer(GlanceModifier.height(6.dp))
                Section("하고 싶은 일", "want", gs, WantBg, WantInk, WantC)
            }
        }
    }
}

/** 가린 상태: 글자 대신 흐린 막대를 그려서 블러처럼 보이게, 가운데 '눌러서 보기' */
@Composable
private fun androidx.glance.layout.ColumnScope.Hidden(data: WidgetData) {
    val p = data.period
    Box(
        modifier = GlanceModifier.fillMaxWidth().defaultWeight().clickable(actionRunCallback<RevealAction>()),
        contentAlignment = Alignment.Center,
    ) {
        Column(modifier = GlanceModifier.fillMaxSize()) {
            BlurSection(p?.must ?: emptyList(), MustBg)
            Spacer(GlanceModifier.height(6.dp))
            BlurSection(p?.want ?: emptyList(), WantBg)
        }
        Row(
            modifier = GlanceModifier.background(Ink).cornerRadius(20.dp).padding(horizontal = 16.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Image(ImageProvider(R.drawable.ic_hide), contentDescription = null, colorFilter = ColorFilter.tint(Bg), modifier = GlanceModifier.size(18.dp))
            Spacer(GlanceModifier.width(6.dp))
            Text("눌러서 보기", style = TextStyle(color = Bg, fontSize = 14.sp, fontWeight = FontWeight.Bold))
        }
    }
}

@Composable
private fun androidx.glance.layout.ColumnScope.BlurSection(list: List<Item>, bg: ColorProvider) {
    Column(modifier = GlanceModifier.fillMaxWidth().defaultWeight().background(bg).cornerRadius(16.dp).padding(10.dp)) {
        Box(modifier = GlanceModifier.width(90.dp).height(12.dp).background(Blur).cornerRadius(6.dp)) {}
        Spacer(GlanceModifier.height(10.dp))
        val n = list.size.coerceIn(2, 5)
        for (i in 0 until n) {
            val w = listOf(170, 120, 150, 100, 140)[i]
            Row(modifier = GlanceModifier.fillMaxWidth().background(Card).cornerRadius(10.dp).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(modifier = GlanceModifier.size(14.dp).background(Blur).cornerRadius(4.dp)) {}
                Spacer(GlanceModifier.width(10.dp))
                Box(modifier = GlanceModifier.width(w.dp).height(10.dp).background(Blur).cornerRadius(5.dp)) {}
            }
            Spacer(GlanceModifier.height(4.dp))
        }
    }
}

/** 동그란 아이콘 버튼 */
/** 개인 | 업무 — 웹앱 제목 옆 버튼과 같은 모양, 아무 쪽이나 누르면 전환 */
@Composable
private fun SpaceSeg(space: String) {
    Row(
        modifier = GlanceModifier.background(Paper).cornerRadius(10.dp).padding(2.dp).clickable(actionRunCallback<SpaceAction>()),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf("personal" to "개인", "work" to "업무").forEach { (v, name) ->
            val on = v == space
            Box(
                modifier = GlanceModifier.cornerRadius(8.dp).background(if (on) Ink else Paper)
                    .padding(horizontal = 7.dp, vertical = 3.dp).clickable(actionRunCallback<SpaceAction>()),
            ) {
                Text(name, style = TextStyle(color = if (on) Bg else Mute, fontSize = 11.sp, fontWeight = FontWeight.Medium))
            }
        }
    }
}

@Composable
private fun CircleButton(icon: Int, label: String, action: Action) {
    Box(
        modifier = GlanceModifier.size(36.dp).background(Paper).cornerRadius(18.dp).clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        Image(
            provider = ImageProvider(icon),
            contentDescription = label,
            colorFilter = ColorFilter.tint(Ink),
            modifier = GlanceModifier.size(20.dp),
        )
    }
}

@Composable
private fun androidx.glance.layout.RowScope.TabSeg(v: String, selected: Boolean) {
    Box(
        modifier = GlanceModifier.defaultWeight().height(34.dp)
            .background(if (selected) Bg else Paper).cornerRadius(9.dp)
            .clickable(actionRunCallback<TabAction>(actionParametersOf(TabP to v))),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            Settings.NAMES[v] ?: v,
            style = TextStyle(color = if (selected) Ink else Mute, fontSize = 14.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, textAlign = TextAlign.Center),
        )
    }
}

@Composable
private fun androidx.glance.layout.ColumnScope.Message(text: String, action: Action, covered: Boolean = false) {
    Box(
        modifier = GlanceModifier.fillMaxWidth().defaultWeight().background(if (covered) Paper else Bg).cornerRadius(16.dp).clickable(action),
        contentAlignment = Alignment.Center,
    ) {
        Text(text, style = TextStyle(color = Mute, fontSize = 13.sp, fontWeight = FontWeight.Medium, textAlign = TextAlign.Center))
    }
}

@Composable
private fun androidx.glance.layout.ColumnScope.Section(
    title: String, kind: String, groups: List<Group>,
    bg: ColorProvider, titleColor: ColorProvider, accent: ColorProvider,
) {
    val all = groups.flatMap { g -> if (kind == "must") g.period.must else g.period.want }
    val left = all.count { !it.done }
    Column(modifier = GlanceModifier.fillMaxWidth().defaultWeight().background(bg).cornerRadius(16.dp).padding(8.dp).clickable(openWeb())) {
        Row(modifier = GlanceModifier.fillMaxWidth().padding(start = 4.dp, bottom = 4.dp).clickable(openWeb()), verticalAlignment = Alignment.CenterVertically) {
            Text(title, style = TextStyle(color = titleColor, fontSize = 14.sp, fontWeight = FontWeight.Bold))
            Spacer(GlanceModifier.width(6.dp))
            if (all.isNotEmpty()) Text("${all.size}개 · 남은 일 $left", style = TextStyle(color = Mute, fontSize = 12.sp))
        }
        if (all.isEmpty()) {
            Text(
                if (kind == "must") "꼭 해야 하는 일을 적어 보세요" else "여유가 생기면 하고 싶은 일을 적어 보세요",
                style = TextStyle(color = Mute, fontSize = 12.sp),
                modifier = GlanceModifier.padding(start = 4.dp, top = 2.dp).clickable(openWeb()),
            )
        } else {
            LazyColumn(modifier = GlanceModifier.fillMaxSize()) {
                groups.forEach { g ->
                    val list = if (kind == "must") g.period.must else g.period.want
                    if (list.isNotEmpty()) {
                        if (g.name.isNotEmpty()) item { GroupHead(g, list) }
                        list.forEach { it2 -> item { ItemRow(g.period.key, kind, it2, accent) } }
                    }
                }
            }
        }
    }
}

/** All 보기: Day / Week / Month 묶음 제목 */
@Composable
private fun GroupHead(g: Group, list: List<Item>) {
    Row(modifier = GlanceModifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, top = 4.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(g.name, style = TextStyle(color = Ink, fontSize = 12.sp, fontWeight = FontWeight.Bold))
        Spacer(GlanceModifier.width(6.dp))
        Text(g.label, style = TextStyle(color = Mute, fontSize = 11.sp), modifier = GlanceModifier.defaultWeight())
        Text("${list.size}개 · 남은 일 ${list.count { !it.done }}", style = TextStyle(color = Mute, fontSize = 11.sp))
    }
}

@Composable
private fun ItemRow(key: String, kind: String, item: Item, color: ColorProvider) {
    Column(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 4.dp)) {
        Row(
            modifier = GlanceModifier.fillMaxWidth().background(Card).cornerRadius(10.dp).padding(start = 2.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CheckBox(
                checked = item.done,
                onCheckedChange = actionRunCallback<ToggleAction>(actionParametersOf(KeyP to item.key.ifEmpty { key }, KindP to kind, IdP to item.id)),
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
            if (item.tag.isNotEmpty()) {
                Text(
                    item.tag,
                    style = TextStyle(color = if (item.tag in NowTags) Bg else Mute, fontSize = 10.sp, fontWeight = FontWeight.Bold),
                    modifier = GlanceModifier.background(if (item.tag in NowTags) Ink else Paper).cornerRadius(6.dp).padding(horizontal = 6.dp, vertical = 2.dp),
                )
                Spacer(GlanceModifier.width(6.dp))
            }
            if (item.subTotal > 0) {
                Text("${item.subDone}/${item.subTotal}", style = TextStyle(color = Mute, fontSize = 11.sp))
            }
        }
    }
}
private val NowTags = setOf("오늘", "이번 주", "이번 달")
