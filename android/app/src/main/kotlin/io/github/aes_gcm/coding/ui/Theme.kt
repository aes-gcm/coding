// Black and white, as in the terminal; colour is only for what went well or wrong. The measures are those of design/tokens.json.
package io.github.aes_gcm.coding.ui

import android.provider.Settings
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.sp
import io.github.aes_gcm.coding.core.Phone

@Immutable class Colors(val dark: Boolean, val paper: Color, val ink: Color, val card: Color, val panel: Color, val form: Color, val formGroup: Color, val hairline: Color, val good: Color, val bad: Color, val secondary: Color, val tertiary: Color)

private val light = Colors(false, Color(0xFFFFFFFF), Color(0xFF000000), Color(0xFFF4F4F4), Color(0xFFFFFFFF), Color(0xFFF2F2F7), Color(0xFFFFFFFF), Color(0x1A000000), Color(0xFF1A8038), Color(0xFFC72929), Color(0x993C3C43), Color(0x4D3C3C43))
private val dark = Colors(true, Color(0xFF000000), Color(0xFFFFFFFF), Color(0xFF161616), Color(0xFF1A1A1A), Color(0xFF000000), Color(0xFF1C1C1E), Color(0x1FFFFFFF), Color(0xFF4DC26B), Color(0xFFFF6B61), Color(0x99EBEBF5), Color(0x4DEBEBF5))

val LocalColors = staticCompositionLocalOf { light }
val LocalPhone = staticCompositionLocalOf<Phone> { error("no phone") }
/** Nothing flows, glides or shimmers. */
val LocalStill = staticCompositionLocalOf { false }

object C {
    val now: Colors @Composable @ReadOnlyComposable get() = LocalColors.current
    val paper: Color @Composable @ReadOnlyComposable get() = now.paper
    val ink: Color @Composable @ReadOnlyComposable get() = now.ink
    val card: Color @Composable @ReadOnlyComposable get() = now.card
    val panel: Color @Composable @ReadOnlyComposable get() = now.panel
    val hairline: Color @Composable @ReadOnlyComposable get() = now.hairline
    val good: Color @Composable @ReadOnlyComposable get() = now.good
    val bad: Color @Composable @ReadOnlyComposable get() = now.bad
    val secondary: Color @Composable @ReadOnlyComposable get() = now.secondary
    val tertiary: Color @Composable @ReadOnlyComposable get() = now.tertiary
}

private val even = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)
private fun style(size: Int, line: Int, w: FontWeight = FontWeight.Normal) = TextStyle(fontSize = size.sp, lineHeight = line.sp, fontWeight = w, lineHeightStyle = even)

object T {
    val title2 = style(22, 28, FontWeight.Bold)
    val title3 = style(20, 26, FontWeight.SemiBold)
    val headline = style(17, 23, FontWeight.SemiBold)
    val body = style(17, 23)
    val callout = style(16, 22)
    val subheadline = style(15, 20)
    val footnote = style(13, 18)
    val caption = style(12, 16)
    val caption2 = style(11, 14)
    /** Text of an answer: a little more air. */
    val answer = style(17, 26)
    val mono = style(13, 19).copy(fontFamily = FontFamily.Monospace)
    val command = style(15, 21).copy(fontFamily = FontFamily.Monospace)
}

val TextStyle.semi: TextStyle get() = copy(fontWeight = FontWeight.SemiBold)
val TextStyle.medium: TextStyle get() = copy(fontWeight = FontWeight.Medium)
val TextStyle.bold: TextStyle get() = copy(fontWeight = FontWeight.Bold)
/** Numbers that count or stand under each other. */
val TextStyle.digits: TextStyle get() = copy(fontFeatureSettings = "tnum")

/** A spring without bounce that is there after some `seconds`, and one with a very small bounce. */
fun <X> smooth(seconds: Double = 0.3): FiniteAnimationSpec<X> = spring(Spring.DampingRatioNoBouncy, stiffness(seconds))
fun <X> snappy(seconds: Double = 0.28): FiniteAnimationSpec<X> = spring(0.85f, stiffness(seconds))
private fun stiffness(s: Double) = (2 * Math.PI / s).let { it * it }.toFloat()
val easeOut = CubicBezierEasing(0f, 0f, 0.58f, 1f)

@Composable fun Theme(phone: Phone, content: @Composable () -> Unit) {
    val c = if (isSystemInDarkTheme()) dark else light
    val scheme = remember(c) {
        val (a, b) = c.ink to c.paper
        val group = if (c.dark) Color(0xFF1C1C1E) else Color(0xFFF2F2F7)
        (if (c.dark) darkColorScheme() else lightColorScheme()).copy(
            primary = a, onPrimary = b, primaryContainer = group, onPrimaryContainer = a, inversePrimary = b, secondary = a, onSecondary = b, secondaryContainer = group, onSecondaryContainer = a, tertiary = a, onTertiary = b, tertiaryContainer = group, onTertiaryContainer = a,
            background = b, onBackground = a, surface = b, onSurface = a, surfaceVariant = group, onSurfaceVariant = if (c.dark) Color(0xFF9A9AA0) else Color(0xFF6C6C70), surfaceTint = Color.Transparent, inverseSurface = a, inverseOnSurface = b, error = c.bad, onError = b, errorContainer = group, onErrorContainer = c.bad,
            outline = c.hairline, outlineVariant = c.hairline, surfaceBright = c.panel, surfaceDim = b, surfaceContainer = c.panel, surfaceContainerHigh = c.panel, surfaceContainerHighest = group, surfaceContainerLow = c.panel, surfaceContainerLowest = b,
        )
    }
    val context = LocalContext.current
    val still = remember { Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f }
    MaterialTheme(colorScheme = scheme) {
        CompositionLocalProvider(
            LocalColors provides c, LocalPhone provides phone, LocalStill provides still, LocalContentColor provides c.ink, LocalTextStyle provides T.body, LocalIndication provides ripple(color = c.ink),
            LocalTextSelectionColors provides TextSelectionColors(c.ink, c.ink.copy(alpha = 0.25f)), content = content,
        )
    }
}
