// This phone's copy of an open session (src/control/mirror.ts). Every entry is an object of its own, so that text that is
// being written draws one entry again and not the conversation.
package io.github.aes_gcm.coding.core

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

@Stable class Entry(first: Item) {
    val id = first.id
    /** Never changes, so asking for it does not make a view wait for changes of the text. */
    val kind = first.kind
    val step = first.step
    var item by mutableStateOf(first)
        private set

    fun put(new: Item) { if (new != item) item = new }

    fun add(text: String, at: Int): Boolean {
        // Counted in UTF-16 units, as the computer counts.
        if (at != item.text.length) return false
        item = item.copy(text = item.text + text)
        return true
    }
}

@Stable class SessionMirror(s: SessionChange.Snapshot) {
    var state by mutableStateOf(s.state)
        private set
    /** Index of the first entry in the whole conversation; earlier ones are asked for. */
    var start by mutableStateOf(s.start)
        private set
    var entries by mutableStateOf(s.items.map(::Entry))
        private set
    var epoch = s.epoch
        private set

    /** False when the change does not fit: something was missed, and a new snapshot is needed. */
    fun apply(c: SessionChange): Boolean {
        when (c) {
            is SessionChange.Snapshot -> {
                state = c.state
                val same = c.epoch == epoch
                val kept = if (same && c.start >= start && c.start <= start + entries.size) entries.take(c.start - start) else emptyList()
                val had = if (same) entries.associateBy { it.id } else emptyMap()
                val now = c.items.map { i -> had[i.id]?.also { it.put(i) } ?: Entry(i) }
                epoch = c.epoch
                // What is on the screen already stays there: the connection was only made again.
                if (!same || entries.map { it.id } != (kept + now).map { it.id }) entries = kept + now
                start = c.start - kept.size
            }
            is SessionChange.State -> state = state.changed(c.change)
            is SessionChange.View -> {
                if (c.epoch != epoch) return false
                for (p in c.put) entry(p.id)?.put(p) ?: run { entries = entries + Entry(p) }
                // An entry of a kind this version does not know is left out.
                for (d in c.deltas) if (entry(d.id)?.add(d.text, d.at) == false) return false
            }
        }
        return true
    }

    /** What changes is nearly always near the end. */
    private fun entry(id: String) = entries.findLast { it.id == id }

    fun prepend(start: Int, items: List<Item>) {
        val have = entries.mapTo(HashSet()) { it.id }
        entries = items.filter { it.id !in have }.map(::Entry) + entries
        this.start = start
    }

    /** Lets go of the oldest entries of a long session; they can be asked for again. */
    fun trim(n: Int) {
        if (entries.size <= n * 2) return
        start += entries.size - n
        entries = entries.takeLast(n)
    }
}
