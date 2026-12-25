// The field to write in, with photos and with the voice.
package io.github.aes_gcm.coding.ui

import android.Manifest
import android.content.ClipDescription
import android.content.ClipboardManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.content.MediaType
import androidx.compose.foundation.content.consume
import androidx.compose.foundation.content.contentReceiver
import androidx.compose.foundation.content.hasMediaType
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import io.github.aes_gcm.coding.BuildConfig
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Dictation
import io.github.aes_gcm.coding.core.Draft
import io.github.aes_gcm.coding.core.Failure
import io.github.aes_gcm.coding.core.Host
import io.github.aes_gcm.coding.core.Outgoing
import io.github.aes_gcm.coding.core.Phone
import io.github.aes_gcm.coding.core.PhoneMicrophone
import io.github.aes_gcm.coding.core.joined
import io.github.aes_gcm.coding.core.said
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

/**
 * Dictation into a draft. A tap on the button begins, another ends; or it is held for as long as one talks. What is said shows at
 * the end of the draft at once, and belongs to it when it has ended.
 */
@Stable class Voice(private val phone: Phone) {
    var talk by mutableStateOf<Dictation?>(null)
        private set
    private var ending: CompletableDeferred<Boolean>? = null
    private var began = 0L
    private var mine = false
    private var down = false
    val said: String get() = talk?.text ?: ""

    fun begin(hosts: List<Host>, d: Draft) {
        if (talk != null) return
        val scribe = try { phone.chats.voice.scribe(hosts, phone.context) } catch (e: Failure) { return phone.say(e.text) }
        lateinit var t: Dictation
        t = Dictation(scribe, PhoneMicrophone(phone.scope), phone.scope) { phone.scope.launch { if (talk === t) end(d) } }
        talk = t
        phone.scope.launch {
            try {
                if (!phone.permits.ask(Manifest.permission.RECORD_AUDIO)) throw Failure("The microphone is not allowed. Allow it for coding in the settings of this phone.")
                if (talk === t) t.start()
            } catch (e: Exception) {
                if (talk !== t) return@launch
                talk = null
                t.cancel()
                phone.say(said(e))
            }
        }
    }

    /** Stop, and put what was said into the draft. False: not all of it could be written down. */
    suspend fun end(d: Draft): Boolean {
        ending?.let { return it.await() }
        val t = talk ?: return true
        val e = CompletableDeferred<Boolean>()
        ending = e
        // It goes on when the screen that asked for it is gone.
        phone.scope.launch {
            var whole = true
            val said = try { t.finish() } catch (x: Exception) { whole = false; phone.say(said(x)); t.text }
            if (talk === t) {
                talk = null
                if (said.isNotEmpty()) d.text = joined(d.text, said)
            } else whole = false
            ending = null
            e.complete(whole)
        }
        return e.await()
    }

    fun cancel() {
        talk?.cancel()
        talk = null
    }

    /** The finger comes down on the button … */
    fun press(hosts: List<Host>, d: Draft) {
        if (down) return
        down = true
        mine = talk == null
        began = System.currentTimeMillis()
        if (mine) begin(hosts, d)
    }

    /** … and goes: after a tap it goes on, after a hold it is done. */
    fun release(d: Draft) {
        if (!down) return
        down = false
        if (!mine || System.currentTimeMillis() - began > 450 && talk?.state == Dictation.State.Listening) phone.scope.launch { end(d) }
    }
}

/** The model that is spoken to and how much it thinks: always in sight, and changed right where one writes. */
class Tuning(val model: String, val effort: String = "", /** A word of the service, and what people read. */ val efforts: List<Pair<String, String>> = emptyList(), val setEffort: (String) -> Unit = {}, val pickModel: () -> Unit) {
    companion object {
        fun name(e: String) = if (e == "xhigh") "Extra high" else e.replaceFirstChar { it.uppercase() }
        fun all(e: List<String>) = e.map { it to name(it) }
    }
}

@Composable private fun TuningChip(t: Tuning, enabled: Boolean) {
    var open by remember { mutableStateOf(false) }
    Box {
        Row(Modifier.clip(CircleShape).background(C.ink.copy(alpha = 0.07f)).clickable(enabled, role = Role.DropdownList) { open = true }.heightIn(min = 34.dp).padding(start = 12.dp, end = 8.dp).semantics { contentDescription = "Model and effort" }, Arrangement.spacedBy(5.dp), Alignment.CenterVertically) {
            AnimatedContent(t.model.ifEmpty { "Choose a model" }, Modifier.weight(1f, false), { fadeIn(smooth(0.25)) togetherWith fadeOut(smooth(0.25)) }, label = "model") { Text(it, style = T.footnote.medium, maxLines = 1, overflow = TextOverflow.MiddleEllipsis) }
            if (t.efforts.isNotEmpty()) Crossfade(t.efforts.find { it.first == t.effort }?.second ?: "Effort", animationSpec = smooth(0.25), label = "effort") { Text(it, color = C.secondary, style = T.footnote, maxLines = 1) }
            Icon(R.drawable.ic_keyboard_arrow_down, 16.dp, C.secondary)
        }
        Menu(open, { open = false }, listOf(MenuItem("Change the model", action = t.pickModel)) + t.efforts.mapIndexed { i, (id, name) -> MenuItem(name, on = id == t.effort, apart = i == 0) { t.setEffort(id) } }, "How much it thinks")
    }
}

/**
 * - `hosts`: the computers that may write down what is said, the one in front of the user first
 * - `guarded`: what is said must be forgotten when that one is locked
 * - `tools`: whether a model may use tools: turned on and off right here
 * - `draws`: what is written is drawn, and not answered
 * - `send`: gets the message at once; when it answers false, the message comes back into the field
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable fun Composer(
    draft: Draft, placeholder: String, busy: Boolean = false, disabled: Boolean = false, photos: Boolean = true, hosts: List<Host> = emptyList(), guarded: Boolean = false, tuning: Tuning? = null,
    tools: Pair<Boolean, (Boolean) -> Unit>? = null, draws: Pair<Boolean, (Boolean) -> Unit>? = null, talkAtOnce: Boolean = false, stop: (() -> Unit)? = null, sends: Boolean = true, send: suspend (Outgoing) -> Boolean,
) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val hand = LocalHapticFeedback.current
    val voice = remember { Voice(phone) }
    val focus = remember { FocusRequester() }
    var menu by remember { mutableStateOf(false) }
    val talk = voice.talk
    val empty = draft.isEmpty && talk == null
    val machines by rememberUpdatedState(hosts)
    val off by rememberUpdatedState(disabled)

    // ---- pictures and files -------------------------------------------------------------------------
    val take = { all: List<Uri> -> phone.scope.launch { for (u in all) phone.take(u, draft) }; Unit }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(Draft.MOST)) { take(it) }
    val files = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { take(it) }
    var shot by remember { mutableStateOf<File?>(null) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = shot
        shot = null
        if (f != null) phone.scope.launch { if (ok) phone.attempt { draft.add(f.readBytes()) }; f.delete() }
    }
    fun photograph() = scope.launch {
        // Android wants it to be allowed, as the app may use the camera for the code of a computer too.
        if (!phone.permits.ask(Manifest.permission.CAMERA)) return@launch phone.say("The camera is not allowed. Allow it for coding in the settings of this phone.")
        val f = File(File(context.cacheDir, "shared").apply { mkdirs() }, "photo-${System.currentTimeMillis()}.jpg")
        shot = f
        try { camera.launch(FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.files", f)) } catch (_: android.content.ActivityNotFoundException) { phone.say("There is no camera app on this phone") }
    }

    fun go() {
        if (draft.isEmpty && voice.talk == null || disabled || !sends) return
        phone.scope.launch {
            // Sent while talking: that ends first.
            if (voice.talk != null && !voice.end(draft)) return@launch
            val m = Outgoing(draft.text.trim(), draft.images)
            if (m.isEmpty) return@launch
            draft.text = ""
            draft.images = emptyList()
            hand.performHapticFeedback(HapticFeedbackType.Confirm)
            if (!send(m)) draft.putBack(m)
        }
    }

    LifecycleEventEffect(Lifecycle.Event.ON_STOP) { phone.scope.launch { voice.end(draft) } }
    DisposableEffect(Unit) { onDispose { phone.scope.launch { voice.end(draft) } } }
    // Locked: nothing of it is kept.
    val known = hosts.firstOrNull()?.known
    LaunchedEffect(known) { if (guarded && known == false) voice.cancel() }
    LaunchedEffect(Unit) {
        if (!talkAtOnce) return@LaunchedEffect
        withTimeoutOrNull(5000) { while (off) delay(100) }
        if (!off) voice.begin(machines, draft)
    }
    LaunchedEffect(talk?.state) { if (talk?.state == Dictation.State.Listening) hand.performHapticFeedback(HapticFeedbackType.ToggleOn) }

    // ---- what it looks like ---------------------------------------------------------------------------
    val field = @Composable { modifier: Modifier ->
        val hint = when (talk?.state) { null -> placeholder; Dictation.State.Starting -> "One moment"; Dictation.State.Listening -> "Listening"; Dictation.State.Finishing -> "Writing it down" }
        if (talk != null) {
            val s = joined(draft.text, voice.said)
            Text(s.ifEmpty { hint }, modifier, if (s.isEmpty()) C.tertiary else C.ink, style = T.body, maxLines = 7, overflow = TextOverflow.StartEllipsis)
        } else BasicTextField(
            draft.input, modifier.fillMaxWidth().focusRequester(focus).testTag("message").contentReceiver { c ->
                if (!photos || !c.hasMediaType(MediaType.Image)) c else c.consume { i -> i.uri?.also { take(listOf(it)) } != null }
            }.onPreviewKeyEvent { e -> if (e.key == Key.Enter && (e.isCtrlPressed || e.isMetaPressed) && e.type == KeyEventType.KeyDown) { go(); true } else false },
            textStyle = T.body.copy(color = C.ink), lineLimits = TextFieldLineLimits.MultiLine(1, 7), cursorBrush = SolidColor(C.ink), keyboardOptions = KeyboardOptions(KeyboardCapitalization.Sentences),
            decorator = { inner -> Box { if (draft.input.text.isEmpty()) Text(hint, color = C.tertiary, maxLines = 1, overflow = TextOverflow.Ellipsis); inner() } },
        )
    }
    val left = @Composable {
        if (talk != null) PlainIcon(R.drawable.ic_close, "Discard what was said", size = 24.dp, tint = C.ink) { voice.cancel() } else if (photos || draws != null || tools != null) Box {
            PlainIcon(R.drawable.ic_add, if (photos) "Add photos" else "More", size = 26.dp, tint = if (disabled) C.tertiary else C.ink, enabled = !disabled) { menu = true }
            val pasted = menu && photos && context.getSystemService(ClipboardManager::class.java).primaryClipDescription?.hasMimeType("image/*") == true
            Menu(menu, { menu = false }, buildList {
                if (photos) {
                    add(MenuItem("Photos", R.drawable.ic_photo_library) { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) })
                    add(MenuItem("Camera", R.drawable.ic_photo_camera) { photograph() })
                    add(MenuItem("Files", R.drawable.ic_folder) { files.launch(arrayOf("image/*", "text/*", "application/json", "application/xml", "application/javascript", "application/x-sh", "application/octet-stream")) })
                    if (pasted) add(MenuItem("Paste the picture", R.drawable.ic_content_paste) { context.getSystemService(ClipboardManager::class.java).primaryClip?.let { c -> take((0 until c.itemCount).mapNotNull { c.getItemAt(it).uri }) } })
                }
                if (draws != null) add(MenuItem("Make a picture", R.drawable.ic_brush, apart = photos) {
                    draws.second(true)
                    // Straight to writing: what it shall show.
                    scope.launch { delay(150); focus.requestFocus() }
                })
                if (tools != null) add(MenuItem("Use tools", R.drawable.ic_handyman, on = tools.first, apart = photos || draws != null) { tools.second(!tools.first) })
            })
        }
    }
    val right = @Composable {
        Microphone(voice, disabled, { voice.press(machines, draft) }, { voice.release(draft) }) { if (voice.talk == null) voice.begin(machines, draft) else phone.scope.launch { voice.end(draft) } }
        if (sends) Action(busy && empty && stop != null, empty || disabled) { if (busy && empty && stop != null) stop() else go() }
    }

    Column(Modifier.padding(12.dp, 6.dp, 12.dp, 8.dp).fillMaxWidth().floating(RoundedCornerShape(26.dp))) {
        AnimatedVisibility(draft.images.isNotEmpty(), enter = fadeIn(smooth()) + expandVertically(smooth()), exit = fadeOut(smooth()) + shrinkVertically(smooth())) { Thumbs(draft) }
        if (tuning != null) {
            // The words have the whole width, and everything else a line of its own.
            field(Modifier.fillMaxWidth().padding(18.dp, 14.dp, 18.dp, 4.dp))
            Row(Modifier.fillMaxWidth().padding(start = if (photos || talk != null || draws != null) 4.dp else 10.dp), Arrangement.spacedBy(2.dp), Alignment.CenterVertically) {
                left()
                Box(Modifier.weight(1f)) {
                    AnimatedContent(draws?.first == true, transitionSpec = { fadeIn(smooth(0.25)) togetherWith fadeOut(smooth(0.25)) }, label = "drawing") { on ->
                        if (on) Row(Modifier.clip(CircleShape).background(C.ink).clickable(onClickLabel = "Stop making a picture") { draws?.second?.invoke(false) }.heightIn(min = 34.dp).padding(horizontal = 13.dp), Arrangement.spacedBy(6.dp), Alignment.CenterVertically) {
                            Icon(R.drawable.ic_brush_fill, 16.dp, C.paper)
                            Text("Picture", color = C.paper, style = T.footnote.semi)
                            Icon(R.drawable.ic_close, 14.dp, C.paper.copy(alpha = 0.7f))
                        } else Box(Modifier.alpha(if (talk == null) 1f else 0.4f)) { TuningChip(tuning, talk == null) }
                    }
                }
                right()
            }
        } else Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            left()
            Box(Modifier.weight(1f).padding(start = if (photos || talk != null) 0.dp else 18.dp, top = 13.dp, bottom = 13.dp)) { field(Modifier) }
            right()
        }
    }
}

/** One button that turns from one thing into the other. */
@Composable private fun Action(stops: Boolean, idle: Boolean, onClick: () -> Unit) {
    val off = idle && !stops
    val ground by animateColorAsState(C.ink.copy(alpha = if (off) 0.12f else 1f), smooth(0.2), label = "ground")
    Box(Modifier.padding(6.dp).size(36.dp).clip(CircleShape).background(ground).clickable(!off, role = Role.Button, onClick = onClick).semantics { contentDescription = if (stops) "Stop" else "Send" }, Alignment.Center) {
        AnimatedContent(stops, transitionSpec = { (slideInVertically(smooth(0.25)) { it } + fadeIn(smooth(0.25))) togetherWith (slideOutVertically(smooth(0.25)) { -it } + fadeOut(smooth(0.25))) }, label = "action") {
            Icon(if (it) R.drawable.ic_stop_fill else R.drawable.ic_arrow_upward, if (it) 24.dp else 22.dp, if (off) C.ink.copy(alpha = 0.4f) else C.paper)
        }
    }
}

@Composable private fun Microphone(voice: Voice, disabled: Boolean, down: () -> Unit, up: () -> Unit, tap: () -> Unit) {
    val talk = voice.talk
    val on = talk != null
    val level by animateFloatAsState((talk?.level ?: 0.0).toFloat(), tween(120, easing = easeOut), label = "level")
    val press by rememberUpdatedState { if (!disabled || voice.talk != null) down() }
    val release by rememberUpdatedState(up)
    val ink = C.ink
    Box(Modifier.size(44.dp, 48.dp).pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown().consume()
            press()
            // Also when the finger has gone elsewhere meanwhile.
            do { val e = awaitPointerEvent(); e.changes.forEach { it.consume() } } while (e.changes.any { it.pressed })
            release()
        }
    }.semantics { role = Role.Button; contentDescription = if (on) "Stop talking" else "Talk"; onClick { tap(); true } }.drawBehind {
        if (!on || talk.state != Dictation.State.Listening) return@drawBehind
        val r = 18.dp.toPx()
        drawCircle(ink.copy(alpha = 0.16f), r * (1 + level * 0.7f))
        drawCircle(ink, r)
    }, Alignment.Center) {
        if (talk != null && talk.state != Dictation.State.Listening) Spinner(20.dp) else Icon(R.drawable.ic_mic, 24.dp, if (on) C.paper else if (disabled) C.ink.copy(alpha = 0.3f) else C.ink)
    }
}

@Composable private fun Thumbs(draft: Draft) = Row(Modifier.horizontalScroll(rememberScrollState()).padding(12.dp, 12.dp, 12.dp, 0.dp), Arrangement.spacedBy(8.dp)) {
    for (p in draft.images) key(p.id) {
        val b = remember { bitmap(p.jpeg) }
        Box(Modifier.size(64.dp).clip(RoundedCornerShape(12.dp)).background(C.card).clickable(onClickLabel = "Remove the photo") { draft.images = draft.images.filter { it.id != p.id } }) {
            if (b != null) Image(b, "Remove the photo", Modifier.size(64.dp), contentScale = ContentScale.Crop)
            Box(Modifier.align(Alignment.TopEnd).padding(4.dp).size(20.dp).clip(CircleShape).background(androidx.compose.ui.graphics.Color.Black.copy(alpha = 0.6f)), Alignment.Center) { Icon(R.drawable.ic_close, 14.dp, androidx.compose.ui.graphics.Color.White) }
        }
    }
}
