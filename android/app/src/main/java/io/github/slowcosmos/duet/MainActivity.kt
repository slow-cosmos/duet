package io.github.slowcosmos.duet

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.CheckBox
import android.widget.Switch
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.lifecycle.lifecycleScope
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.GoogleAuthProvider
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await

/** 로그인과 위젯 추가만 하는 작은 화면. 할 일 관리는 웹앱(같은 데이터)에서 */
class MainActivity : ComponentActivity() {
    private lateinit var status: TextView
    private lateinit var signIn: Button
    private lateinit var signOut: Button
    private lateinit var addWidget: Button
    private lateinit var notiBtn: Button
    private lateinit var notiStatus: TextView
    private lateinit var notiSection: LinearLayout
    private val askNoti = registerForActivityResult(ActivityResultContracts.RequestPermission()) { refresh() }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // 위젯을 길게 눌러 '설정'으로 들어온 경우: 바로 확인 처리(설정은 이 화면에서 바꾸면 즉시 반영)
        val widgetId = intent?.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
            ?: AppWidgetManager.INVALID_APPWIDGET_ID
        if (widgetId != AppWidgetManager.INVALID_APPWIDGET_ID) {
            setResult(RESULT_OK, Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId))
        }
        val dp = resources.displayMetrics.density
        fun btn(text: String, dark: Boolean) = Button(this).apply {
            this.text = text
            isAllCaps = false
            textSize = 16f
            setTextColor(if (dark) Color.WHITE else Color.parseColor("#1C1C1F"))
            background = GradientDrawable().apply {
                cornerRadius = 14 * dp
                setColor(Color.parseColor(if (dark) "#1C1C1F" else "#EFEDEA"))
            }
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, (52 * dp).toInt()).apply { topMargin = (10 * dp).toInt() }
        }

        val title = TextView(this).apply {
            text = "Duet"
            textSize = 30f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#1C1C1F"))
        }
        status = TextView(this).apply {
            textSize = 15f
            setTextColor(Color.parseColor("#6B6D75"))
            setPadding(0, (8 * dp).toInt(), 0, (16 * dp).toInt())
        }
        signIn = btn("Google로 로그인", true).apply { setOnClickListener { doSignIn() } }
        addWidget = btn("홈 화면에 위젯 추가", true).apply { setOnClickListener { pinWidget() } }
        val openWeb = btn("Duet 열기 (할 일 관리)", false).apply {
            setOnClickListener { startActivity(webIntent()) }
        }
        signOut = btn("로그아웃", false).apply { setOnClickListener { doSignOut() } }
        notiBtn = btn("할 일 알림 허용하기", true).apply { setOnClickListener { askNotiPermission() } }
        notiStatus = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#3A3A3E"))
            setPadding(0, (8 * dp).toInt(), 0, 0)
        }
        val syncNow = btn("알림 예약 지금 다시 하기", false).apply {
            setOnClickListener {
                notiStatus.text = "예약하는 중…"
                lifecycleScope.launch { try { Reminders.sync(this@MainActivity) } catch (e: Exception) { }; refresh() }
            }
        }
        val testBtn = btn("테스트 알림 (10초 뒤)", false).apply {
            setOnClickListener {
                if (!Reminders.canNotify(this@MainActivity)) { askNotiPermission(); return@setOnClickListener }
                Reminders.test(this@MainActivity)
                status.text = "10초 뒤에 테스트 알림이 와요. 화면을 꺼 두고 기다려 보세요."
            }
        }
        val exactBtn = btn("정확한 시간 알림 허용하기", false).apply {
            setOnClickListener {
                if (Build.VERSION.SDK_INT >= 31) startActivity(Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName")))
            }
        }
        notiSection = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, (22 * dp).toInt(), 0, 0)
            addView(TextView(this@MainActivity).apply {
                text = "알림 상태"; textSize = 15f; typeface = Typeface.DEFAULT_BOLD; setTextColor(Color.parseColor("#1C1C1F"))
            })
            addView(notiStatus); addView(syncNow); addView(testBtn)
            if (!Reminders.exactAllowed(this@MainActivity)) addView(exactBtn)
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#F7F6F4"))
            setPadding((28 * dp).toInt(), (28 * dp).toInt(), (28 * dp).toInt(), (28 * dp).toInt())
            addView(title); addView(status); addView(signIn); addView(notiBtn); addView(addWidget); addView(openWeb)
            addView(settingsView(dp))
            addView(notiSection)
            addView(signOut)
        }
        setContentView(android.widget.ScrollView(this).apply { isFillViewport = true; setBackgroundColor(Color.parseColor("#F7F6F4")); addView(root) }, LinearLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
        Reminders.ensureChannel(this)
        refresh()
    }

    /** 위젯 설정: 보여줄 탭(Day/Week/Month), 눌러야 보이게 가리기 */
    private fun settingsView(dp: Float) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, (22 * dp).toInt(), 0, (6 * dp).toInt())
        addView(TextView(this@MainActivity).apply {
            text = "위젯 설정"
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#1C1C1F"))
        })
        addView(TextView(this@MainActivity).apply {
            text = "위젯에 보여줄 목록 (빠른 추가도 여기로 들어가요)"
            textSize = 13f
            setTextColor(Color.parseColor("#6B6D75"))
            setPadding(0, (6 * dp).toInt(), 0, 0)
        })
        addView(android.widget.RadioGroup(this@MainActivity).apply {
            orientation = android.widget.RadioGroup.HORIZONTAL
            val cur = Settings.space(this@MainActivity)
            listOf("personal" to "개인", "work" to "업무").forEach { (v, label) ->
                addView(android.widget.RadioButton(this@MainActivity).apply {
                    id = android.view.View.generateViewId(); text = label; textSize = 15f; isChecked = v == cur
                    setOnCheckedChangeListener { _, on -> if (on) { Settings.setSpace(this@MainActivity, v); updateWidgets() } }
                })
            }
        })
        addView(TextView(this@MainActivity).apply {
            text = "위젯 위쪽 탭에 보여줄 보기"
            textSize = 13f
            setTextColor(Color.parseColor("#6B6D75"))
            setPadding(0, (6 * dp).toInt(), 0, 0)
        })
        val row = LinearLayout(this@MainActivity).apply { orientation = LinearLayout.HORIZONTAL }
        val current = Settings.views(this@MainActivity)
        Settings.ALL.forEach { v ->
            row.addView(CheckBox(this@MainActivity).apply {
                text = Settings.NAMES[v]
                textSize = 15f
                isChecked = v in current
                setOnCheckedChangeListener { b, on ->
                    Settings.setView(this@MainActivity, v, on)
                    if (!on && Settings.ALL.none { Settings.isOn(this@MainActivity, it) }) {
                        // 하나는 남겨둠
                        Settings.setView(this@MainActivity, v, true); b.isChecked = true
                    }
                    updateWidgets()
                }
            })
        }
        addView(row)
        addView(Switch(this@MainActivity).apply {
            text = "눌러야 보이게 가리기 (1분 뒤 다시 가려짐)"
            textSize = 15f
            isChecked = Settings.hide(this@MainActivity)
            setPadding(0, (10 * dp).toInt(), 0, 0)
            setOnCheckedChangeListener { _, on -> Settings.setHide(this@MainActivity, on); updateWidgets() }
        })
    }

    private fun updateWidgets() {
        lifecycleScope.launch { try { refreshAllWidgets(this@MainActivity) } catch (e: Exception) { } }
    }

    private fun refresh() {
        val user = FirebaseAuth.getInstance().currentUser
        if (user == null) {
            status.text = "웹앱과 같은 Google 계정으로 로그인하면\n위젯에 오늘·이번 주 할 일이 나와요."
        } else {
            status.text = "${user.email ?: "로그인됨"} 으로 로그인했어요.\n위젯을 추가하면 바로 보여요."
        }
        signIn.visibility = if (user == null) android.view.View.VISIBLE else android.view.View.GONE
        addWidget.visibility = if (user != null) android.view.View.VISIBLE else android.view.View.GONE
        signOut.visibility = if (user != null) android.view.View.VISIBLE else android.view.View.GONE
        notiBtn.visibility = if (user != null && !Reminders.canNotify(this)) android.view.View.VISIBLE else android.view.View.GONE
        if (user != null) Reminders.syncSoon(this)
        notiStatus.text = Reminders.status(this)
        updateWidgets()
    }

    override fun onResume() {
        super.onResume()
        if (::notiStatus.isInitialized) refresh()
    }

    private fun askNotiPermission() {
        if (Build.VERSION.SDK_INT >= 33) askNoti.launch(android.Manifest.permission.POST_NOTIFICATIONS)
    }

    private fun doSignIn() {
        val option = GetSignInWithGoogleOption.Builder(getString(R.string.default_web_client_id)).build()
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        lifecycleScope.launch {
            try {
                val result = CredentialManager.create(this@MainActivity).getCredential(this@MainActivity, request)
                val cred = result.credential
                if (cred is CustomCredential && cred.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                    val google = GoogleIdTokenCredential.createFrom(cred.data)
                    FirebaseAuth.getInstance().signInWithCredential(GoogleAuthProvider.getCredential(google.idToken, null)).await()
                    if (!Reminders.canNotify(this@MainActivity)) askNotiPermission()
                }
            } catch (e: Exception) {
                status.text = "로그인하지 못했어요: ${e.javaClass.simpleName}\n${e.message ?: ""}"
                return@launch
            }
            refresh()
        }
    }

    private fun doSignOut() {
        FirebaseAuth.getInstance().signOut()
        lifecycleScope.launch {
            try { CredentialManager.create(this@MainActivity).clearCredentialState(ClearCredentialStateRequest()) } catch (e: Exception) { }
            refresh()
        }
    }

    private fun pinWidget() {
        val mgr = getSystemService(AppWidgetManager::class.java)
        if (mgr != null && mgr.isRequestPinAppWidgetSupported) {
            mgr.requestPinAppWidget(ComponentName(this, DuetWidgetReceiver::class.java), null, null)
        } else {
            status.text = "홈 화면을 길게 눌러 위젯 → Duet을 골라 추가해 주세요."
        }
    }
}
