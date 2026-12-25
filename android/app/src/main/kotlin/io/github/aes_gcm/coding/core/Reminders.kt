// Android has no list of reminders that every phone shares. So this app keeps one: a model adds to it, Settings show it, and an
// alarm of the phone brings each one at its time, also when the app is closed. Notifications that a model sets go the same way.
package io.github.aes_gcm.coding.core

import android.Manifest
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.github.aes_gcm.coding.App
import io.github.aes_gcm.coding.MainActivity
import io.github.aes_gcm.coding.R
import java.io.File
import java.io.IOException

data class Reminder(
    val id: String, val title: String, val due: Long? = null, /** Only the day is meant. */ val day: Boolean = false, val notes: String = "", val priority: String = "none", val done: Boolean = false,
    /** Not in the list: only something to be said at its time. */
    val notice: Boolean = false,
) {
    /** When it is said: in the morning, if only the day is known. */
    val rings: Long? get() = due?.let { if (day) it + 9 * 3_600_000 else it }
    fun json() = some("id" to id, "title" to title, "due" to due, "day" to day, "notes" to notes, "priority" to priority, "done" to done, "notice" to notice)
    companion object { fun read(j: Json): Reminder? = Reminder(j["id"].string ?: return null, j["title"].string ?: "", j["due"].long, j["day"].bool, j["notes"].string ?: "", j["priority"].string ?: "none", j["done"].bool, j["notice"].bool) }
}

@Stable class Reminders(private val context: Context, files: File) {
    private val file = File(files, "reminders.json")
    private var read = false
    var all by mutableStateOf<List<Reminder>>(emptyList())
        private set
    val list: List<Reminder> get() = all.filter { !it.notice }

    fun load() {
        if (read) return
        read = true
        all = try { Json.parse(file.readText()).array.mapNotNull(Reminder::read) } catch (_: IOException) { emptyList() } catch (_: Failure) { emptyList() }
    }

    fun put(r: Reminder) {
        load()
        all = if (all.any { it.id == r.id }) all.map { if (it.id == r.id) r else it } else all + r
        save()
        set(r)
    }

    fun remove(id: String) {
        load()
        val r = all.find { it.id == id } ?: return
        all = all.filter { it.id != id }
        save()
        set(r.copy(due = null))
        context.getSystemService(NotificationManager::class.java).cancel(id, 1)
    }

    private fun save() = writeWhole(file, json(all.map { it.json() }).write().toByteArray())

    private fun alarm(id: String) = PendingIntent.getBroadcast(context, 0, Intent(context, Bell::class.java).setAction("ring").setData(android.net.Uri.fromParts("reminder", id, null)), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    private fun set(r: Reminder) {
        val a = context.getSystemService(AlarmManager::class.java)
        val at = r.rings
        if (at == null || r.done || at < System.currentTimeMillis() - 1000) return a.cancel(alarm(r.id))
        if (a.canScheduleExactAlarms()) a.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm(r.id)) else a.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, alarm(r.id))
    }

    /** Alarms are gone when the phone was started anew. What was missed meanwhile is said now. */
    fun again() {
        load()
        for (r in all) if (!r.done && (r.rings ?: continue) < System.currentTimeMillis()) { if (r.notice) ring(r.id) } else set(r)
    }

    fun ring(id: String) {
        load()
        val r = all.find { it.id == id && !it.done } ?: return
        val m = context.getSystemService(NotificationManager::class.java)
        m.createNotificationChannel(NotificationChannel("reminders", "Reminders and notifications", NotificationManager.IMPORTANCE_HIGH))
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(context, "reminders").setSmallIcon(R.drawable.icon_small).setContentTitle(r.title).setContentIntent(open).setAutoCancel(true).setCategory(Notification.CATEGORY_REMINDER)
        if (r.notes.isNotEmpty()) n.setContentText(r.notes).setStyle(Notification.BigTextStyle().bigText(r.notes)) else n.setStyle(Notification.BigTextStyle().bigText(r.title))
        if (!r.notice) n.addAction(Notification.Action.Builder(null, "Done", PendingIntent.getBroadcast(context, 0, Intent(context, Bell::class.java).setAction("done").setData(android.net.Uri.fromParts("reminder", id, null)), PendingIntent.FLAG_IMMUTABLE)).build())
        m.notify(id, 1, n.build())
        if (r.notice) {
            all = all.filter { it.id != id }
            save()
        }
    }

    fun done(id: String) {
        load()
        all.find { it.id == id }?.let { put(it.copy(done = true)) }
        context.getSystemService(NotificationManager::class.java).cancel(id, 1)
    }
}

/** Woken by an alarm, by a tap on "Done", and when the phone was started. */
class Bell : BroadcastReceiver() {
    override fun onReceive(context: Context, i: Intent) {
        val r = App.phone(context).reminders
        val id = i.data?.schemeSpecificPart
        when (i.action) {
            "ring" -> if (id != null) r.ring(id)
            "done" -> if (id != null) r.done(id)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED, Intent.ACTION_TIMEZONE_CHANGED -> r.again()
        }
    }
}

private suspend fun Phone.mayNotify() {
    if (android.os.Build.VERSION.SDK_INT >= 33 && !permits.ask(Manifest.permission.POST_NOTIFICATIONS) || !context.getSystemService(NotificationManager::class.java).areNotificationsEnabled()) throw Failure("The user has not allowed notifications. They can change it: Settings of Android, Apps, coding, Notifications.")
}

fun reminderTools(phone: Phone): List<Tool> {
    val r = phone.reminders
    val fields = mapOf("title" to text("What to remember"), "due" to text("When, such as 2026-12-24T15:00 or 2026-12-24; empty for no time"), "notes" to text("Notes"), "priority" to choice("How important", listOf("none", "low", "medium", "high")))
    fun show(x: Reminder) = "[${x.id}] ${if (x.done) "(done) " else ""}${x.title}" + (x.due?.let { ", due ${Moment.write(it, x.day)}" } ?: "") + (if (x.priority != "none") ", priority ${x.priority}" else "") + if (x.notes.isNotEmpty()) "\n   ${x.notes.take(300)}" else ""
    fun find(id: String) = r.list.find { it.id == id.trim('[', ']', ' ') } ?: throw Failure("There is no reminder with this id. List the reminders again.")
    fun fill(x: Reminder, j: Json): Reminder {
        var y = x
        j["title"].string?.let { y = y.copy(title = it) }
        j["notes"].string?.let { y = y.copy(notes = it) }
        j["priority"].string?.let { p -> y = y.copy(priority = p.takeIf { it in setOf("low", "medium", "high") } ?: "none") }
        j["due"].string?.let { d -> y = if (d.isBlank()) y.copy(due = null, day = false) else Moment.read(d).let { y.copy(due = it.ms, day = it.day) } }
        if (j["done"] is Json.Bool) y = y.copy(done = j["done"].bool)
        return y
    }
    return listOf(
        Tool("reminders_list", Kit.reminders, "The user's reminders, with their ids.", schema(mapOf("done" to flag("Also those that are done"))), "Looked into the reminders", "Looking into the reminders", "looked into the reminders", "looked into the reminders # times") { j ->
            val all = r.list.filter { !it.done || j["done"].bool }.sortedBy { it.due ?: Long.MAX_VALUE }
            ToolResult(if (all.isEmpty()) "No reminders." else all.take(200).joinToString("\n", transform = ::show))
        },
        Tool("reminder_add", Kit.reminders, "Add a reminder. The app keeps them in a list, and shows a notification when one is due.", schema(fields, "title"), "Added a reminder:", "Adding a reminder:", "added a reminder", "added # reminders", { it["title"].string }) { j ->
            val x = fill(Reminder(ToolBox.shortId(), need(j, "title")), j)
            if (x.due != null) phone.mayNotify()
            r.put(x)
            ToolResult("Added: ${show(x)}")
        },
        Tool("reminder_change", Kit.reminders, "Change a reminder, or mark it as done. Only what is given changes.", schema(fields + mapOf("id" to text("Its id from reminders_list"), "done" to flag("Whether it is done")), "id"), "Changed a reminder", "Changing a reminder", "changed a reminder", "changed # reminders") { j ->
            val x = fill(find(need(j, "id")), j)
            r.put(x)
            ToolResult("Changed: ${show(x)}")
        },
        Tool("reminder_delete", Kit.reminders, "Delete a reminder. To finish one, mark it as done instead.", schema(mapOf("id" to text("Its id from reminders_list")), "id"), "Deleted a reminder", "Deleting a reminder", "deleted a reminder", "deleted # reminders",
            asks = { j -> r.list.find { it.id == j["id"].string?.trim('[', ']', ' ') }?.let { "Delete the reminder \"${it.title}\"?" } }) { j ->
            val x = find(need(j, "id"))
            r.remove(x.id)
            ToolResult("Deleted: ${x.title}")
        },
        Tool("notify", Kit.notices, "Send the user a notification at a certain time: for \"tell me in 20 minutes\". For things to be ticked off, a reminder is better.", schema(mapOf("text" to text("What it says"), "at" to text("When, such as 2026-12-24T15:00"), "in_minutes" to number("Or in how many minutes from now")), "text"),
            "Set a notification:", "Setting a notification:", "set a notification", "set # notifications", { it["text"].string }) { j ->
            val t = need(j, "text")
            val at = j["in_minutes"].number?.let { System.currentTimeMillis() + (it * 60_000).toLong() } ?: Moment.read(need(j, "at")).ms
            if (at <= System.currentTimeMillis()) throw Failure("This time has passed already.")
            phone.mayNotify()
            val x = Reminder(ToolBox.shortId(), t, at, notice = true)
            r.put(x)
            ToolResult("It comes at ${Moment.write(at)}. Its id: ${x.id}")
        },
        Tool("notifications", Kit.notices, "The notifications that are still to come; with \"cancel\" one of them is taken back.", schema(mapOf("cancel" to text("The id of one to take back"))), "Looked at the notifications", "Looking at the notifications", "looked at the notifications", "looked at the notifications # times") { j ->
            j["cancel"].string?.takeIf { it.isNotBlank() }?.let { r.remove(it.trim('[', ']', ' ')) }
            val all = r.all.filter { it.notice }.sortedBy { it.due }
            ToolResult(if (all.isEmpty()) "None is set." else all.joinToString("\n") { "[${it.id}] ${Moment.write(it.due ?: 0)}: ${it.title}" })
        },
    )
}
