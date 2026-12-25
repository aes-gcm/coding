// A panel from below, as Android has it: half of the screen first, and all of it when it is drawn up.
package io.github.aes_gcm.coding.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.SheetState
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.github.aes_gcm.coding.R
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Lets the panel go down before it is gone. */
@OptIn(ExperimentalMaterial3Api::class) class SheetHand(private val state: SheetState, private val scope: CoroutineScope, private val gone: () -> Unit) {
    fun close(then: () -> Unit = {}) { scope.launch { state.hide() }.invokeOnCompletion { gone(); then() } }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun Sheet(onClose: () -> Unit, /** All of the screen from the start: for what has fields to write in. */ whole: Boolean = false, color: Color = C.panel, content: @Composable ColumnScope.(SheetHand) -> Unit) {
    val state = rememberModalBottomSheetState(skipPartiallyExpanded = whole)
    val scope = rememberCoroutineScope()
    val hand = remember(state) { SheetHand(state, scope, onClose) }
    ModalBottomSheet(
        onClose, Modifier.statusBarsPadding(), state, shape = RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp), containerColor = color, scrimColor = Color.Black.copy(alpha = 0.45f),
        dragHandle = { Box(Modifier.padding(top = 8.dp, bottom = 2.dp).size(36.dp, 4.dp).background(C.tertiary, CircleShape)) },
    ) {
        Box {
            // As high as it can be: what is in it may be loaded later, and nothing shall jump then.
            Column(Modifier.fillMaxWidth().fillMaxHeight(if (whole) 1f else 0.94f).imePadding()) { content(hand) }
            ToastInSheet()
        }
    }
}

/** What is said while a panel is open shows above it: the panel is a window of its own. */
@Composable private fun ToastInSheet() = Box(Modifier.fillMaxWidth()) { ToastView() }

@Composable fun SheetHead(title: String, close: (() -> Unit)? = null, back: (() -> Unit)? = null, right: (@Composable () -> Unit)? = null) = Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.size(44.dp)) { if (back != null) Back(back) else if (close != null) RoundButton(R.drawable.ic_close, "Close", onClick = close) }
    Text(title, Modifier.weight(1f).padding(horizontal = 8.dp).semantics { heading() }, style = T.headline, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    Box(Modifier.heightIn(min = 44.dp).then(if (right == null) Modifier.size(44.dp) else Modifier), Alignment.Center) { right?.invoke() }
}
