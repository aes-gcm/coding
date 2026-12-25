// Linking a computer: scan the code it shows, or paste its address; then a finger, a face or the code of the phone.
package io.github.aes_gcm.coding.screens

import android.Manifest
import android.content.ClipboardManager
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Link
import io.github.aes_gcm.coding.ui.*
import kotlinx.coroutines.launch
import java.util.concurrent.Executors

@Composable fun LinkScreen(back: () -> Unit) = Column(Modifier.fillMaxSize().background(C.paper)) {
    TopBar("Add a computer", left = { Back(back) })
    LinkView(false)
}

@Composable fun LinkView(first: Boolean) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    var link by remember { mutableStateOf<Link?>(null) }
    var scanning by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    DisposableEffect(Unit) { phone.error = ""; onDispose { phone.error = "" } }
    Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).navigationBarsPadding(), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 460.dp).fillMaxWidth().padding(28.dp, 24.dp, 28.dp, if (first) 92.dp else 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(if (first) 48.dp else 72.dp))
            Mark(8.dp)
            Spacer(Modifier.height(32.dp))
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(if (link != null) "Link this phone" else if (first) "Your computers, from here" else "Link another computer", style = T.title2, textAlign = TextAlign.Center)
                if (link != null) Text("It can use your computer from now on. Your finger, your face or the code of this phone protects it.", color = C.secondary, textAlign = TextAlign.Center) else {
                    Text("Run this on the computer, then scan the code it shows.", color = C.secondary, textAlign = TextAlign.Center)
                    Text("coding remote link", Modifier.background(C.card, CircleShape).padding(horizontal = 14.dp, vertical = 9.dp), style = T.command)
                }
                if (phone.error.isNotEmpty()) Text(phone.error, Modifier.padding(top = 6.dp), C.bad, style = T.subheadline, textAlign = TextAlign.Center)
            }
            Spacer(Modifier.height(48.dp))
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                val l = link
                if (l != null) {
                    MainButton("Link this phone", busy = busy) { busy = true; phone.scope.launch { if (!phone.link(l)) link = null; busy = false } }
                    MainButton("Cancel", quiet = true, enabled = !busy) { link = null }
                } else {
                    MainButton("Scan the code") { scanning = true }
                    MainButton("Paste the address", quiet = true) {
                        phone.error = ""
                        link = Link.read(context.getSystemService(ClipboardManager::class.java).primaryClip?.getItemAt(0)?.coerceToText(context)?.toString() ?: "")
                        if (link == null) phone.say("There is no address of a computer in the clipboard")
                    }
                    Text("On a device that is linked already: Settings, the computer, Link another device.", Modifier.padding(top = 4.dp), C.secondary, style = T.footnote, textAlign = TextAlign.Center)
                }
            }
        }
    }
    if (scanning) Scanner({ scanning = false }) { scanning = false; phone.error = ""; link = it }
}

@Composable private fun Scanner(close: () -> Unit, found: (Link) -> Unit) = Sheet(close, whole = true) { hand ->
    val phone = LocalPhone.current
    val context = LocalContext.current
    var allowed by remember { mutableStateOf(if (phone.permits.has(Manifest.permission.CAMERA)) true else null) }
    var other by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { allowed = phone.permits.ask(Manifest.permission.CAMERA) }
    SheetHead("Scan the code", close = { hand.close() })
    if (allowed == false) Notice(R.drawable.ic_photo_camera, "The camera is not allowed", "Allow it for coding in the settings of this phone, or paste the address instead.") {
        MainButton("Open Settings") { phone.activity?.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))) }
    } else Column(Modifier.fillMaxWidth().padding(20.dp), Arrangement.spacedBy(18.dp), Alignment.CenterHorizontally) {
        Box(Modifier.widthIn(max = 480.dp).fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(28.dp)).background(C.card)) { if (allowed == true) Camera { t -> val l = Link.read(t); if (l != null) hand.close { found(l) } else other = true } }
        Text(if (other) "That is not the code of: coding remote link" else "Hold the phone so that the whole code is in the picture.", color = C.secondary, style = T.subheadline, textAlign = TextAlign.Center)
    }
}

/** Finds a code in the brightness of a picture; without the services of Google. */
class CodeReader {
    private val reader = QRCodeReader()
    private val hints = mapOf(DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE), DecodeHintType.TRY_HARDER to true)

    /** `row`: how many bytes a line takes, which may be more than it is wide. */
    fun read(light: ByteArray, row: Int, width: Int, height: Int): String? {
        val s = PlanarYUVLuminanceSource(light, row, height, 0, 0, width, height, false)
        // Light on dark as well: a terminal may show it so.
        for (x in listOf(s, s.invert())) try { return reader.decode(BinaryBitmap(HybridBinarizer(x)), hints).text } catch (_: ReaderException) {} finally { reader.reset() }
        return null
    }
}

@Composable private fun Camera(onText: (String) -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val said by rememberUpdatedState(onText)
    val view = remember { PreviewView(context).apply { scaleType = PreviewView.ScaleType.FILL_CENTER; implementationMode = PreviewView.ImplementationMode.COMPATIBLE } }
    val thread = remember { Executors.newSingleThreadExecutor() }
    DisposableEffect(Unit) { onDispose { thread.shutdown() } }
    LaunchedEffect(owner) {
        phone.attempt {
            val cameras = ProcessCameraProvider.awaitInstance(context)
            val preview = Preview.Builder().build().apply { surfaceProvider = view.surfaceProvider }
            // A dense code of 49 squares needs more than the usual 640 x 480.
            val eye = ImageAnalysis.Builder().setResolutionSelector(ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(android.util.Size(1280, 960), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()).setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build()
            val reader = CodeReader()
            eye.setAnalyzer(thread) { i ->
                i.use {
                    val p = i.planes[0]
                    val d = ByteArray(p.buffer.remaining()).also(p.buffer::get)
                    val t = reader.read(d, p.rowStride, i.width, i.height)
                    if (t != null) view.post { said(t) }
                }
            }
            cameras.unbindAll()
            try {
                cameras.bindToLifecycle(owner, if (cameras.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA)) CameraSelector.DEFAULT_BACK_CAMERA else CameraSelector.DEFAULT_FRONT_CAMERA, preview, eye)
                kotlinx.coroutines.awaitCancellation()
            } finally { cameras.unbindAll() }
        }
    }
    AndroidView({ view }, Modifier.fillMaxSize())
}
