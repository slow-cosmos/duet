package io.github.slowcosmos.duet

import android.app.Activity
import android.os.Bundle

/** 웹앱이 알림 시간을 바꾼 직후 부르는 화면 없는 화면: 알림 예약을 바로 다시 하고 닫힘 */
class SyncActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Reminders.syncSoon(this, delaySec = 3) // 웹에서 저장한 내용이 서버에 닿을 시간
        finish()
        @Suppress("DEPRECATION") overridePendingTransition(0, 0)
    }
}
