// Pictures in a conversation: the size of a hand, or as wide as a message; whole when they are tapped.
package io.github.aes_gcm.coding.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import io.github.aes_gcm.coding.BuildConfig
import io.github.aes_gcm.coding.R
import io.github.aes_gcm.coding.core.Phone
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException
import kotlin.math.abs

fun bitmap(d: ByteArray): ImageBitmap? = BitmapFactory.decodeByteArray(d, 0, d.size)?.asImageBitmap()

/** A picture in a file, read away from the screen. */
@Composable fun picture(f: File): ImageBitmap? {
    var b by remember(f) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(f) { b = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(f.path)?.asImageBitmap() } }
    return b
}

@Composable fun Pictures(images: List<ImageBitmap>, trailing: Boolean = false, /** One that was made, and not one that was sent. */ large: Boolean = false) {
    var shown by remember { mutableStateOf<ImageBitmap?>(null) }
    val shape = RoundedCornerShape(if (large) 24.dp else 16.dp)
    val context = LocalContext.current
    val phone = LocalPhone.current
    Column(verticalArrangement = Arrangement.spacedBy(6.dp), horizontalAlignment = if (trailing) Alignment.End else Alignment.Start) {
        for (i in images) Box {
            Image(i, "Picture", Modifier.then(if (large) Modifier.fillMaxWidth().heightIn(max = 600.dp) else Modifier.widthIn(max = 260.dp).heightIn(max = 280.dp)).clip(shape).border(0.5.dp, C.hairline, shape).clickable { shown = i }, contentScale = if (large) ContentScale.FillWidth else ContentScale.Fit)
            if (large) Box(Modifier.align(Alignment.BottomEnd).padding(12.dp).size(40.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)).clickable(onClickLabel = "Share the picture") { phone.share(context, i.asAndroidBitmap()) }, Alignment.Center) { Icon(R.drawable.ic_share, 20.dp, Color.White, label = "Share the picture") }
        }
    }
    shown?.let { i -> Dialog({ shown = null }, DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) { Viewer(i) { shown = null } } }
}

/** One picture on the whole screen: two fingers or two taps bring it nearer, one tap hides everything else, drawing it down closes it. */
@Composable private fun Viewer(image: ImageBitmap, close: () -> Unit) {
    val phone = LocalPhone.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var bare by remember { mutableStateOf(false) }
    var more by remember { mutableStateOf(false) }
    var zoom by remember { mutableFloatStateOf(1f) }
    var at by remember { mutableStateOf(Offset.Zero) }
    val down = remember { Animatable(0f) }
    val near = remember { Animatable(0f) }
    LaunchedEffect(Unit) { near.animateTo(1f, smooth(0.3)) }
    fun hold(o: Offset, z: Float, s: IntSize): Offset {
        val k = minOf(s.width.toFloat() / image.width, s.height.toFloat() / image.height)
        val (x, y) = maxOf(0f, (image.width * k * z - s.width) / 2) to maxOf(0f, (image.height * k * z - s.height) / 2)
        return Offset(o.x.coerceIn(-x, x), o.y.coerceIn(-y, y))
    }
    Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = (near.value * (1 - abs(down.value) / 900f)).coerceIn(0f, 1f)))) {
        Image(image, "Picture", Modifier.fillMaxSize().pointerInput(Unit) {
            detectTapGestures(onDoubleTap = { p -> if (zoom > 1.01f) { zoom = 1f; at = Offset.Zero } else { zoom = 2.5f; at = hold((Offset(size.width / 2f, size.height / 2f) - p) * 1.5f, 2.5f, size) } }) { bare = !bare }
        }.pointerInput(Unit) {
            awaitEachGesture {
                awaitFirstDown(false)
                var moved = false
                while (true) {
                    val e = awaitPointerEvent()
                    if (e.changes.none { it.pressed }) break
                    val z = e.calculateZoom()
                    val p = e.calculatePan()
                    if (e.changes.size > 1 || zoom > 1.01f) {
                        val old = zoom
                        zoom = (zoom * z).coerceIn(1f, 5f)
                        val c = e.calculateCentroid(false).takeIf { it != Offset.Unspecified } ?: Offset(size.width / 2f, size.height / 2f)
                        val from = c - Offset(size.width / 2f, size.height / 2f)
                        at = hold((at - from) * (zoom / old) + from + p, zoom, size)
                        moved = true
                    } else if (moved || abs(p.y) > abs(p.x)) { scope.launch { down.snapTo(down.value + p.y) }; moved = true }
                    if (moved) e.changes.forEach { if (it.positionChanged()) it.consume() }
                }
                if (zoom <= 1.01f && down.value != 0f) { if (abs(down.value) > 140.dp.toPx()) close() else scope.launch { down.animateTo(0f, smooth()) } }
            }
        }.graphicsLayer {
            val s = zoom * (0.86f + 0.14f * near.value) * (1 - abs(down.value) / 4000f)
            scaleX = s
            scaleY = s
            translationX = at.x
            translationY = at.y + down.value
            alpha = near.value
        }, contentScale = ContentScale.Fit)
        AnimatedVisibility(!bare, enter = fadeIn(smooth(0.2)), exit = fadeOut(smooth(0.2))) {
            Row(Modifier.fillMaxWidth().safeDrawingPadding().padding(horizontal = 16.dp, vertical = 6.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                @Composable fun button(icon: Int, label: String, action: () -> Unit) = Box(Modifier.size(46.dp).clip(CircleShape).background(Color(0xCC2A2A2A)).clickable(onClickLabel = label, onClick = action), Alignment.Center) { Icon(icon, 24.dp, Color.White, label = label) }
                button(R.drawable.ic_close, "Close", close)
                Spacer(Modifier.weight(1f))
                Box {
                    button(R.drawable.ic_more_horiz, "More") { more = true }
                    Menu(more, { more = false }, listOf(MenuItem("Copy", R.drawable.ic_content_copy) { phone.copyPicture(context, image.asAndroidBitmap()) }))
                }
                button(R.drawable.ic_download, "Save to the photos") { phone.savePicture(context, image.asAndroidBitmap()) }
                Box(Modifier.clip(CircleShape).background(Color.White).clickable { phone.share(context, image.asAndroidBitmap()) }.heightIn(min = 46.dp).padding(horizontal = 20.dp), Alignment.Center) { Text("Share", color = Color.Black, style = T.body.semi) }
            }
        }
        ToastView()
    }
}

/** Other apps read it from here, as long as they are allowed to. */
private fun shared(context: Context, b: Bitmap): Uri {
    val f = File(File(context.cacheDir, "shared").apply { mkdirs(); listFiles()?.filter { it.lastModified() < System.currentTimeMillis() - 86_400_000 }?.forEach { it.delete() } }, "picture-${System.currentTimeMillis()}.jpg")
    f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 95, it) }
    return FileProvider.getUriForFile(context, "${BuildConfig.APPLICATION_ID}.files", f)
}

fun Phone.share(context: Context, b: Bitmap) {
    scope.launch { attempt {
        val u = withContext(Dispatchers.IO) { shared(context, b) }
        val i = Intent(Intent.ACTION_SEND).setType("image/jpeg").putExtra(Intent.EXTRA_STREAM, u).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).apply { clipData = ClipData.newRawUri(null, u) }
        activity?.startActivity(Intent.createChooser(i, null))
    } }
}

fun Phone.copyPicture(context: Context, b: Bitmap) {
    scope.launch { attempt {
        val u = withContext(Dispatchers.IO) { shared(context, b) }
        context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newUri(context.contentResolver, "Picture", u))
        say("Copied")
    } }
}

/** Into the photos of the phone, and says whether it is there. */
fun Phone.savePicture(context: Context, b: Bitmap) {
    scope.launch {
        val ok = withContext(Dispatchers.IO) {
            val r = context.contentResolver
            val v = ContentValues().apply { put(MediaStore.Images.Media.DISPLAY_NAME, "coding-${System.currentTimeMillis()}.jpg"); put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg"); put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/coding"); put(MediaStore.Images.Media.IS_PENDING, 1) }
            val u = r.insert(MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v) ?: return@withContext false
            try {
                r.openOutputStream(u)?.use { b.compress(Bitmap.CompressFormat.JPEG, 95, it) } ?: throw IOException()
                r.update(u, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
                true
            } catch (_: IOException) { r.delete(u, null, null); false }
        }
        say(if (ok) "Saved to your photos" else "Not saved: there may be no room left on this phone.")
    }
}
