package io.github.aes_gcm.coding

import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.content.IntentCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.navigation3.runtime.NavEntry
import androidx.navigation3.ui.NavDisplay
import io.github.aes_gcm.coding.core.Phone
import io.github.aes_gcm.coding.core.Route
import io.github.aes_gcm.coding.core.clock
import io.github.aes_gcm.coding.screens.*
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.launch
import java.time.format.DateTimeFormatter
import java.util.Locale

class MainActivity : ComponentActivity() {
    private lateinit var phone: Phone

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT), SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT))
        window.isNavigationBarContrastEnforced = false
        // The list of open apps shows nothing of what was being read.
        if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false) else window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        clock = DateTimeFormatter.ofPattern(if (android.text.format.DateFormat.is24HourFormat(this)) "HH:mm" else "h:mm a", Locale.ENGLISH)
        phone = App.phone(this)
        phone.activity = this
        phone.permits.belongTo(this)
        if (savedInstanceState == null) take(intent)
        phone.start()
        setContent { Theme(phone) { Root(phone) } }
        lifecycleScope.launch { snapshotFlow { phone.local.busy }.collect { if (it) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) } }
        lifecycleScope.launch { snapshotFlow { work(false) }.collect { if (lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) Work.set(this@MainActivity, it) } }
    }

    /** What goes on when the app is left. A download from its beginning, an answer only then. */
    private fun work(leaving: Boolean): String? = if (phone.local.downloading) "Downloading a model" else if (leaving && phone.chats.all.any { it.busy }) "Writing an answer" else null

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        take(intent)
    }

    override fun onStart() {
        super.onStart()
        phone.activity = this
        phone.came()
        Work.set(this, work(false))
    }

    override fun onStop() {
        super.onStop()
        if (isChangingConfigurations) return
        work(true)?.let { Work.set(this, it) }
        phone.went()
    }

    override fun onDestroy() {
        super.onDestroy()
        if (phone.activity === this) {
            phone.activity = null
            phone.permits.leave()
        }
    }

    /** From a shortcut, or from "Share" in another app. */
    private fun take(i: Intent) {
        // Tests: what lies in the clipboard cannot be set from outside.
        if (BuildConfig.DEBUG) i.getStringExtra("clip")?.let { copy(this, it) }
        when (i.action) {
            "$packageName.CHAT" -> phone.want(Phone.Wanted.Chat)
            "$packageName.SESSION" -> phone.want(Phone.Wanted.Session(false))
            "$packageName.TALK" -> phone.want(Phone.Wanted.Session(true))
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
                val files = if (i.action == Intent.ACTION_SEND) listOfNotNull(IntentCompat.getParcelableExtra(i, Intent.EXTRA_STREAM, Uri::class.java)) else IntentCompat.getParcelableArrayListExtra(i, Intent.EXTRA_STREAM, Uri::class.java) ?: emptyList()
                val text = if (files.isEmpty()) i.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(200_000) ?: "" else ""
                if (files.isNotEmpty() || text.isNotEmpty()) phone.want(Phone.Wanted.Given(files.take(20), text))
            }
        }
        // Taken once: Android keeps it for when the screen is made anew.
        setIntent(Intent(this, MainActivity::class.java))
    }
}

@Composable private fun Root(phone: Phone) {
    val still = LocalStill.current
    val go = tween<androidx.compose.ui.unit.IntOffset>(320, easing = androidx.compose.animation.core.FastOutSlowInEasing)
    val back = { phone.path = phone.path.dropLast(1) }
    // Asked for from outside: as soon as there is something to do it with.
    LaunchedEffect(phone.canStart) { if (phone.canStart) phone.takeWanted() }
    Box(Modifier.fillMaxSize().background(C.paper)) {
        NavDisplay(
            listOf(Route.Home) + phone.path, onBack = back,
            transitionSpec = { if (still) EnterTransition.None togetherWith ExitTransition.None else slideInHorizontally(go) { it } togetherWith slideOutHorizontally(go) { -it / 4 } },
            popTransitionSpec = { if (still) EnterTransition.None togetherWith ExitTransition.None else slideInHorizontally(go) { -it / 4 } togetherWith slideOutHorizontally(go) { it } },
            predictivePopTransitionSpec = { slideInHorizontally(go) { -it / 4 } togetherWith slideOutHorizontally(go) { it } },
        ) { r ->
            NavEntry(r, r.id) {
                when (r) {
                    Route.Home -> HomeScreen()
                    is Route.ChatWith -> ChatScreen(r.chat, back)
                    is Route.TalkWith -> TalkScreen(r.talk, back)
                    is Route.Computer -> phone.host(r.host)?.let { ComputerScreen(it, back) }
                    Route.Settings -> SettingsScreen(back)
                    Route.Providers -> ProvidersScreen(back)
                    Route.Voice -> VoiceScreen(back)
                    Route.Local -> LocalScreen(back)
                    Route.Tools -> ToolsScreen(back)
                    Route.Painter -> PainterScreen(back)
                    Route.Search -> SearchScreen(back)
                    Route.Memory -> MemoryScreen(back)
                    Route.Reminders -> RemindersScreen(back)
                    Route.Servers -> ServersScreen(back)
                    Route.Instructions -> InstructionsScreen(back)
                    Route.Keep -> KeepScreen(back)
                    Route.Link -> LinkScreen(back)
                }
            }
        }
        ToastView()
    }
}

/** Why the app wants to read in Health Connect: Android asks every app for such a page. */
class WhyActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            Theme(App.phone(this)) {
                Column(Modifier.fillMaxSize().background(C.paper).safeDrawingPadding().padding(28.dp), Arrangement.spacedBy(16.dp)) {
                    Mark(6.dp)
                    Text("coding and your health data", style = T.title2)
                    Text("In a chat you can ask a model about your steps, your sleep and the like, or tell it to write down a weight. Only then the app reads or writes that in Health Connect.")
                    Text("What it finds goes into this chat, and so to the service whose model you are chatting with. It goes nowhere else, and the app keeps it only as a part of the chat on this phone.")
                    Text("You can turn it off: here in Health Connect, or in the app under Settings, Tools, Health.", color = C.secondary)
                }
            }
        }
    }
}
