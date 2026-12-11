package io.github.slowcosmos.duet

import android.app.Activity
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import com.google.firebase.auth.FirebaseAuth
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** 위젯의 + 버튼: 작은 입력창 → 오늘(Day) '해야 할 일'에 추가 */
class QuickAddActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (FirebaseAuth.getInstance().currentUser == null) {
            Toast.makeText(this, "Duet 위젯 설정에서 먼저 로그인해 주세요", Toast.LENGTH_LONG).show()
            startActivity(android.content.Intent(this, MainActivity::class.java)); finish(); return
        }
        val dp = resources.displayMetrics.density
        fun px(v: Int) = (v * dp).toInt()

        val title = TextView(this).apply {
            text = "오늘 · 해야 할 일 추가" + if (Settings.space(this@QuickAddActivity) == "work") " (업무)" else ""
            textSize = 17f; typeface = Typeface.DEFAULT_BOLD; setTextColor(Color.parseColor("#17181C"))
        }
        val input = EditText(this).apply {
            hint = "할 일 추가"
            textSize = 16f
            setSingleLine(true)
            imeOptions = EditorInfo.IME_ACTION_DONE
            background = GradientDrawable().apply { cornerRadius = 12 * dp; setColor(Color.parseColor("#F4F4F2")) }
            setPadding(px(14), px(12), px(14), px(12))
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = px(12) }
        }
        fun btn(label: String, dark: Boolean) = Button(this).apply {
            text = label; isAllCaps = false; textSize = 15f
            setTextColor(if (dark) Color.WHITE else Color.parseColor("#17181C"))
            background = GradientDrawable().apply { cornerRadius = 12 * dp; setColor(Color.parseColor(if (dark) "#17181C" else "#F4F4F2")) }
            layoutParams = LinearLayout.LayoutParams(0, px(46), 1f).apply { marginStart = px(4); marginEnd = px(4) }
        }
        val cancel = btn("취소", false).apply { setOnClickListener { finish() } }
        val add = btn("추가", true)
        var busy = false
        fun submit() {
            val t = input.text.toString().trim()
            if (t.isEmpty() || busy) return
            busy = true; add.isEnabled = false
            CoroutineScope(Dispatchers.Main).launch {
                withContext(Dispatchers.IO) { Repo.add(Repo.dayKey(), "must", t, Settings.space(this@QuickAddActivity)) }
                try { refreshAllWidgets(this@QuickAddActivity) } catch (e: Exception) { }
                Toast.makeText(this@QuickAddActivity, "오늘 해야 할 일에 추가했어요", Toast.LENGTH_SHORT).show()
                finish()
            }
        }
        add.setOnClickListener { submit() }
        input.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_DONE) { submit(); true } else false }

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = px(14) }
            addView(cancel); addView(add)
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(px(20), px(20), px(16), px(16))
            background = GradientDrawable().apply { cornerRadius = 22 * dp; setColor(Color.WHITE) }
            addView(title); addView(input); addView(row)
        }
        setContentView(root)
        window.setBackgroundDrawableResource(android.R.color.transparent)
        window.setLayout((resources.displayMetrics.widthPixels * 0.9).toInt(), WRAP_CONTENT)
        window.setGravity(Gravity.CENTER)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE or WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        input.requestFocus()
    }
}
