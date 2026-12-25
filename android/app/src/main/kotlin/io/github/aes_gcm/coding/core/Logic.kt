// What is decided without a screen: what is said about a computer, how chats are grouped, how paths are written. The same
// rules as in web/src/logic.ts.
package io.github.aes_gcm.coding.core

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import kotlin.math.roundToInt

data class ComputerStatus(val text: String, val needs: Int = 0, val on: Boolean = false)

/** A few words, always of the same kind and in the same place, so that nothing moves when they change. */
val Host.status: ComputerStatus get() = when {
    phase == Host.Phase.Off -> ComputerStatus("Off or asleep")
    phase == Host.Phase.Locked -> ComputerStatus("Locked")
    phase == Host.Phase.Refused -> ComputerStatus("Not linked")
    phase == Host.Phase.Blocked && (!known || slow) -> ComputerStatus("No access")
    phase == Host.Phase.Offline && (!known || slow) -> ComputerStatus("No internet")
    phase == Host.Phase.Connecting && (!known || slow) -> ComputerStatus("Connecting")
    else -> statusOf(sessions)
}

fun statusOf(sessions: List<SessionSummary>): ComputerStatus {
    val needs = sessions.count { it.asks.isNotEmpty() }
    val busy = sessions.count { it.busy }
    return ComputerStatus(if (needs == 1) "Needs you" else if (needs > 1) "$needs need you" else if (busy > 0) "$busy working" else if (sessions.isEmpty()) "On" else "${sessions.size} open", needs, true)
}

private val zone: ZoneId get() = ZoneId.systemDefault()
private fun day(ms: Double, z: ZoneId): LocalDate = Instant.ofEpochMilli(ms.toLong()).atZone(z).toLocalDate()
private fun pattern(p: String) = DateTimeFormatter.ofPattern(p, Locale.UK)

/** Chats by day: today, yesterday, the week before, then by month. They come newest first. */
fun <T> byDay(all: List<T>, now: Long = System.currentTimeMillis(), z: ZoneId = zone, updated: (T) -> Double): List<Pair<String, List<T>>> {
    val today = day(now.toDouble(), z)
    val out = ArrayList<Pair<String, ArrayList<T>>>()
    for (c in all) {
        val d = day(updated(c), z)
        val name = if (d >= today) "Today" else if (d >= today.minusDays(1)) "Yesterday" else if (d >= today.minusDays(7)) "Previous 7 days" else d.format(pattern(if (d.year == today.year) "MMMM" else "MMMM yyyy"))
        if (out.lastOrNull()?.first == name) out.last().second += c else out += name to arrayListOf(c)
    }
    return out
}

/** How the clock of this phone is read: 22:02 or 10:02 PM. Set when the app starts. */
var clock: DateTimeFormatter = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT)

/** When a chat was last used. Not "5m ago": that would change while being read. */
fun whenUsed(ms: Double, now: Long = System.currentTimeMillis(), z: ZoneId = zone): String {
    val d = day(ms, z)
    val today = day(now.toDouble(), z)
    return if (d >= today.minusDays(1)) Instant.ofEpochMilli(ms.toLong()).atZone(z).format(clock) else d.format(pattern(if (d >= today.minusDays(7)) "EEE" else "d MMM"))
}

fun ago(ms: Double, now: Long = System.currentTimeMillis()): String {
    val s = (now - ms) / 1000
    return if (s < 60) "just now" else if (s < 3600) "${(s / 60).toInt()} min ago" else if (s < 86400) "${(s / 3600).toInt()} h ago" else "on ${day(ms, zone).format(pattern("d MMM"))}"
}

fun duration(seconds: Double): String {
    val s = maxOf(0.0, seconds).roundToInt()
    return if (s < 60) "${s}s" else if (s < 3600) "${s / 60}m ${s % 60}s" else "${s / 3600}h ${s % 3600 / 60}m"
}

/** The newest chats asked again, put in front of the older ones that were loaded before. */
fun refreshed(old: List<ChatSummary>, page: List<ChatSummary>, total: Int): List<ChatSummary> {
    val last = page.lastOrNull() ?: return page
    if (page.size >= total) return page
    val have = page.mapTo(HashSet()) { it.id }
    return page + old.filter { it.id !in have && it.updated <= last.updated }
}

fun extended(old: List<ChatSummary>, page: List<ChatSummary>): List<ChatSummary> {
    val have = old.mapTo(HashSet()) { it.id }
    return old + page.filter { it.id !in have }
}

// ---- paths, of macOS, Linux and Windows ----------------------------------------------------

private fun parts(p: String) = p.split('/', '\\').filter { it.isNotEmpty() }

/** The last two parts of a path; a user's own folder by name. */
fun shortPath(p: String): String {
    if (Regex("(/(Users|home)/[^/]+|[A-Za-z]:\\\\Users\\\\[^\\\\]+)[\\\\/]?").matches(p)) return "Home folder"
    return parts(p).takeLast(2).joinToString("/").ifEmpty { p }
}

/** ~ for the home folder. */
fun nicePath(p: String, home: String? = null): String = if (home.isNullOrEmpty() || !(p == home || p.startsWith("$home/") || p.startsWith("$home\\"))) p else "~" + p.drop(home.length)

/** The last part of a path, or the whole of a root such as / or C:\ */
fun folderName(p: String, home: String? = null): String = if (p == home) "Home folder" else parts(p).lastOrNull() ?: p

fun inside(folder: String, name: String): String {
    val sep = if ('\\' in folder) "\\" else "/"
    return if (folder.endsWith(sep)) folder + name else folder + sep + name
}

/** What was written and what is being said, as one text. */
fun joined(written: String, said: String): String = if (said.isEmpty()) written else if (written.isEmpty() || written.last().isWhitespace()) written + said else "$written $said"
