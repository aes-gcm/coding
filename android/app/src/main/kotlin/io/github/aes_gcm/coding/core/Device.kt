// What the phone itself knows and can do, for a model: the calendar, Health Connect, places and weather. Android asks the user
// before the first use of each. Reminders and notifications are in Reminders.kt.
package io.github.aes_gcm.coding.core

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentUris
import android.content.ContentValues
import android.database.Cursor
import android.location.Location
import android.location.LocationManager
import android.os.CancellationSignal
import android.provider.CalendarContract
import android.provider.CalendarContract.Calendars
import android.provider.CalendarContract.Events
import android.provider.CalendarContract.Instances
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.aggregate.AggregationResult
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.*
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.request.AggregateGroupByDurationRequest
import androidx.health.connect.client.request.AggregateGroupByPeriodRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.BloodGlucose
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import androidx.health.connect.client.units.Percentage
import androidx.health.connect.client.units.Temperature
import androidx.health.connect.client.units.Volume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Request
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.Period
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.coroutines.resume
import kotlin.math.abs
import kotlin.reflect.KClass

fun phoneTools(phone: Phone): List<Tool> = calendarTools(phone) + reminderTools(phone) + healthTools(phone) + placeTools(phone)

// ---- events ----------------------------------------------------------------------------------------------

private class Event(
    val id: Long, val title: String, val begin: Long, val end: Long, val whole: Boolean, val place: String, val notes: String, val rule: String, val calendar: String, val calendarId: Long, val zone: String,
    /** When the first of a series begins. */
    val first: Long,
) {
    val zoneId: ZoneId get() = if (whole) ZoneOffset.UTC else ZoneId.systemDefault()
    fun show(): String {
        val a = Moment.write(begin, whole, zoneId)
        // A whole day ends when the next one begins.
        val b = Moment.write(if (whole) maxOf(begin, end - 1) else end, whole, zoneId)
        return "[$id${if (rule.isEmpty()) "" else "@$begin"}] $a" + (if (whole) (if (a == b) ", all day" else " to $b, all day") else " to $b") + ": $title" + (if (place.isEmpty()) "" else ", at $place") + (if (rule.isEmpty()) "" else ", repeats") + " ($calendar)" + if (notes.isEmpty()) "" else "\n   ${notes.take(300)}"
    }
}

private fun <T> Cursor?.all(f: (Cursor) -> T): List<T> = this?.use { c -> buildList { while (c.moveToNext()) add(f(c)) } } ?: emptyList()

private class Days(private val phone: Phone) {
    private val r = phone.context.contentResolver

    suspend fun allowed() {
        if (!phone.permits.ask(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR)) throw Failure("The user has not allowed this app to use the calendar. They can change it: Settings of Android, Apps, coding, Permissions.")
    }

    private class Place(val id: Long, val name: String)
    private fun calendars() = r.query(Calendars.CONTENT_URI, arrayOf(Calendars._ID, Calendars.CALENDAR_DISPLAY_NAME), "${Calendars.CALENDAR_ACCESS_LEVEL} >= ${Calendars.CAL_ACCESS_CONTRIBUTOR}", null, "${Calendars.IS_PRIMARY} DESC, ${Calendars.VISIBLE} DESC, ${Calendars._ID}").all { Place(it.getLong(0), it.getString(1) ?: "") }
    fun calendar(name: String?): Long {
        val all = calendars()
        if (!name.isNullOrBlank()) return (all.find { it.name.equals(name.trim(), ignoreCase = true) } ?: throw Failure("There is no calendar \"$name\". There are: ${all.joinToString(", ") { it.name }}.")).id
        return (all.firstOrNull() ?: throw Failure("There is no calendar on this phone that can be written to. Tell the user to add an account with one.")).id
    }

    fun between(from: Long, to: Long): List<Event> = r.query(
        Instances.CONTENT_URI.buildUpon().also { ContentUris.appendId(it, from); ContentUris.appendId(it, to) }.build(),
        arrayOf(Instances.EVENT_ID, Instances.TITLE, Instances.BEGIN, Instances.END, Instances.ALL_DAY, Instances.EVENT_LOCATION, Instances.DESCRIPTION, Instances.RRULE, Instances.CALENDAR_DISPLAY_NAME, Instances.CALENDAR_ID, Instances.EVENT_TIMEZONE, Instances.DTSTART), null, null, "${Instances.BEGIN} ASC",
    ).all { Event(it.getLong(0), it.getString(1) ?: "", it.getLong(2), it.getLong(3), it.getInt(4) == 1, it.getString(5) ?: "", it.getString(6) ?: "", it.getString(7) ?: "", it.getString(8) ?: "", it.getLong(9), it.getString(10) ?: "UTC", it.getLong(11)) }

    /** One time of an event that repeats has its own time behind the id. */
    fun find(text: String): Event {
        val p = text.trim('[', ']', ' ').split('@')
        val id = p[0].toLongOrNull() ?: throw Failure("There is no event with this id. List the events again.")
        val at = p.getOrNull(1)?.toLongOrNull() ?: r.query(ContentUris.withAppendedId(Events.CONTENT_URI, id), arrayOf(Events.DTSTART), "${Events.DELETED} = 0", null, null).all { it.getLong(0) }.firstOrNull() ?: throw Failure("There is no event with this id. List the events again.")
        return between(at - 1, at + 1).find { it.id == id && it.begin == at } ?: throw Failure("There is no event with this id. List the events again.")
    }

    /** `e`: what it was before; null for a new one. */
    fun values(j: Json, e: Event?): ContentValues {
        val v = ContentValues()
        j["title"].string?.let { v.put(Events.TITLE, it) }
        j["location"].string?.let { v.put(Events.EVENT_LOCATION, it) }
        val notes = listOfNotNull(j["notes"].string, j["url"].string).joinToString("\n")
        if (notes.isNotEmpty()) v.put(Events.DESCRIPTION, notes)
        val start = j["start"].string?.takeIf { it.isNotBlank() }?.let(Moment::read)
        val end = j["end"].string?.takeIf { it.isNotBlank() }?.let(Moment::read)
        val rule = when (j["repeat"].string) { "daily" -> "FREQ=DAILY"; "weekly" -> "FREQ=WEEKLY"; "monthly" -> "FREQ=MONTHLY"; "yearly" -> "FREQ=YEARLY"; "none" -> ""; else -> e?.rule ?: "" }
        if (start != null || end != null || e == null || rule != e.rule) {
            val whole = start?.day ?: e?.whole ?: false
            fun utc(x: Moment.Read) = x.at.toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
            val a = start?.let { if (whole) utc(it) else it.ms } ?: e!!.begin
            // Moved, it stays as long as it was.
            val long = e?.takeIf { it.whole == whole }?.let { it.end - it.begin } ?: if (whole) 86_400_000 else 3_600_000
            val b = end?.let { if (whole) utc(it) + 86_400_000 else it.ms } ?: (a + long)
            if (b < a) throw Failure("The end is before the beginning.")
            v.put(Events.DTSTART, a)
            v.put(Events.ALL_DAY, if (whole) 1 else 0)
            v.put(Events.EVENT_TIMEZONE, if (whole) "UTC" else ZoneId.systemDefault().id)
            if (rule.isEmpty()) {
                v.put(Events.DTEND, b)
                v.putNull(Events.DURATION)
                v.putNull(Events.RRULE)
            } else {
                v.put(Events.DURATION, if (whole) "P${(b - a) / 86_400_000}D" else "PT${(b - a) / 1000}S")
                v.putNull(Events.DTEND)
                v.put(Events.RRULE, rule)
            }
        }
        return v
    }

    fun alert(id: Long, j: Json) {
        val m = j["alert_minutes"].int ?: return
        r.delete(CalendarContract.Reminders.CONTENT_URI, "${CalendarContract.Reminders.EVENT_ID} = ?", arrayOf("$id"))
        if (m >= 0) r.insert(CalendarContract.Reminders.CONTENT_URI, ContentValues().apply { put(CalendarContract.Reminders.EVENT_ID, id); put(CalendarContract.Reminders.MINUTES, m); put(CalendarContract.Reminders.METHOD, CalendarContract.Reminders.METHOD_ALERT) })
    }

    fun insert(v: ContentValues): Long = r.insert(Events.CONTENT_URI, v)?.let(ContentUris::parseId) ?: throw Failure("The calendar did not take it.")
    fun update(id: Long, v: ContentValues) { if (v.size() > 0) r.update(ContentUris.withAppendedId(Events.CONTENT_URI, id), v, null, null) }
    fun delete(id: Long) { r.delete(ContentUris.withAppendedId(Events.CONTENT_URI, id), null, null) }
    /** One time of a series becomes something else. */
    fun except(e: Event, v: ContentValues): Long = r.insert(ContentUris.withAppendedId(Events.CONTENT_EXCEPTION_URI, e.id), v.apply { put(Events.ORIGINAL_INSTANCE_TIME, e.begin); remove(Events.RRULE); remove(Events.DURATION) })?.let(ContentUris::parseId) ?: throw Failure("The calendar did not take it.")

    /** A series ends right before this time of it. */
    fun endBefore(e: Event) {
        val until = Instant.ofEpochMilli(e.begin - 1000).atZone(ZoneOffset.UTC).format(DateTimeFormatter.ofPattern(if (e.whole) "yyyyMMdd" else "yyyyMMdd'T'HHmmss'Z'"))
        update(e.id, ContentValues().apply { put(Events.RRULE, e.rule.split(';').filter { !it.startsWith("UNTIL=") && !it.startsWith("COUNT=") }.joinToString(";") + ";UNTIL=$until") })
    }
}

private fun calendarTools(phone: Phone): List<Tool> {
    val days = Days(phone)
    val fields = mapOf(
        "title" to text("What it is"), "start" to text("When it begins, such as 2026-12-24T15:00, or 2026-12-24 for a whole day"), "end" to text("When it ends; an hour later if left out"), "location" to text("Where"), "notes" to text("Notes"), "url" to text("An address to open"),
        "alert_minutes" to number("Remind this many minutes before; -1 for not at all"), "repeat" to choice("How often it comes again", listOf("none", "daily", "weekly", "monthly", "yearly")), "calendar" to text("The name of the calendar, if not the usual one"),
    )
    val later = flag("For an event that repeats: also all later ones")
    /** Everything about calendars is asked of another program, and may take a while. */
    suspend fun <T> look(f: () -> T): T { days.allowed(); return withContext(Dispatchers.IO) { f() } }
    return listOf(
        Tool("calendar_events", Kit.calendar, "The user's events in a span of time, with their ids.", schema(mapOf("from" to text("From when; now if left out"), "to" to text("Until when; a week later if left out"), "query" to text("Only events with these words"))),
            "Looked into the calendar", "Looking into the calendar", "looked into the calendar", "looked into the calendar # times") { j ->
            val t = Moment.span(j, 7)
            val q = j["query"].string ?: ""
            val all = look { days.between(t.start, t.end) }.filter { e -> q.isBlank() || listOf(e.title, e.place, e.notes).any { it.contains(q.trim(), ignoreCase = true) } }
            ToolResult(if (all.isEmpty()) "No events from ${Moment.write(t.start)} to ${Moment.write(t.end)}." else all.take(150).joinToString("\n") { it.show() })
        },
        Tool("calendar_add", Kit.calendar, "Add an event to the user's calendar.", schema(fields, "title", "start"), "Added to the calendar:", "Adding to the calendar:", "added an event", "added # events", { it["title"].string }) { j ->
            need(j, "title")
            need(j, "start")
            ToolResult("Added: " + look {
                val v = days.values(j, null).apply { put(Events.CALENDAR_ID, days.calendar(j["calendar"].string)) }
                val id = days.insert(v)
                days.alert(id, j)
                days.find("$id").show()
            })
        },
        Tool("calendar_change", Kit.calendar, "Change an event. Only what is given changes.", schema(fields + mapOf("id" to text("Its id from calendar_events"), "all_later" to later), "id"), "Changed an event", "Changing an event", "changed an event", "changed # events") { j ->
            ToolResult("Changed: " + look {
                val e = days.find(need(j, "id"))
                val v = days.values(j, e)
                val move = j["calendar"].string?.takeIf { it.isNotBlank() }?.let(days::calendar)
                val id = if (e.rule.isEmpty() || j["all_later"].bool && e.begin == e.first) {
                    if (move != null) v.put(Events.CALENDAR_ID, move)
                    days.update(e.id, v)
                    e.id
                } else if (!j["all_later"].bool) days.except(e, v.apply { if (!containsKey(Events.DTSTART)) { put(Events.DTSTART, e.begin); put(Events.DTEND, e.end) } else if (!containsKey(Events.DTEND) || getAsLong(Events.DTEND) == null) put(Events.DTEND, getAsLong(Events.DTSTART) + e.end - e.begin) }) else {
                    // The series ends here, and another one begins with what is new.
                    val whole = days.values(obj("title" to e.title, "location" to e.place, "notes" to e.notes) + j, e)
                    if (!whole.containsKey(Events.DTSTART)) {
                        whole.put(Events.DTSTART, e.begin)
                        whole.put(Events.ALL_DAY, if (e.whole) 1 else 0)
                        whole.put(Events.EVENT_TIMEZONE, e.zone)
                        whole.put(Events.DURATION, if (e.whole) "P${(e.end - e.begin) / 86_400_000}D" else "PT${(e.end - e.begin) / 1000}S")
                        whole.put(Events.RRULE, e.rule)
                    }
                    whole.put(Events.CALENDAR_ID, move ?: e.calendarId)
                    days.endBefore(e)
                    days.insert(whole)
                }
                days.alert(id, j)
                days.find("$id").show()
            })
        },
        Tool("calendar_delete", Kit.calendar, "Delete an event.", schema(mapOf("id" to text("Its id from calendar_events"), "all_later" to later), "id"), "Deleted an event", "Deleting an event", "deleted an event", "deleted # events",
            asks = { j -> try { if (!phone.permits.has(Manifest.permission.READ_CALENDAR)) null else days.find(j["id"].string ?: "").let { e -> "Delete \"${e.title}\", ${if (e.whole) Instant.ofEpochMilli(e.begin).atZone(ZoneOffset.UTC).format(DateTimeFormatter.ofPattern("EEEE d MMMM yyyy", Locale.UK)) else ToolBox.moment(e.begin)}${if (j["all_later"].bool && e.rule.isNotEmpty()) ", and all later ones" else ""}?" } } catch (_: Failure) { null } }) { j ->
            ToolResult("Deleted: " + look {
                val e = days.find(need(j, "id"))
                if (e.rule.isEmpty() || j["all_later"].bool && e.begin == e.first) days.delete(e.id) else if (j["all_later"].bool) days.endBefore(e) else days.except(e, ContentValues().apply { put(Events.STATUS, Events.STATUS_CANCELED) })
                e.title
            })
        },
    )
}

// ---- Health Connect ----------------------------------------------------------------------------------------------------

private class Metric(
    val name: String, val says: String, val type: KClass<out Record>,
    /** What Health Connect adds up itself, without counting two devices twice. */
    val sum: AggregateMetric<*>? = null,
    val average: List<AggregateMetric<*>> = emptyList(),
    /** The value of one entry, where Health Connect does not count itself. */
    val each: ((Record) -> Pair<Instant, Double>)? = null,
    val write: ((Double, Instant, ZoneOffset) -> Record)? = null,
)

private fun amount(v: Any?): Double? = when (v) {
    is Long -> v.toDouble()
    is Double -> v
    is Duration -> v.toMinutes().toDouble()
    is Length -> v.inKilometers
    is Energy -> v.inKilocalories
    is Mass -> v.inGrams
    is Volume -> v.inMilliliters
    else -> null
}

private val METRICS = listOf(
    Metric("steps", "steps", StepsRecord::class, StepsRecord.COUNT_TOTAL), Metric("distance", "km", DistanceRecord::class, DistanceRecord.DISTANCE_TOTAL),
    Metric("active_energy", "kcal", ActiveCaloriesBurnedRecord::class, ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL), Metric("total_energy", "kcal", TotalCaloriesBurnedRecord::class, TotalCaloriesBurnedRecord.ENERGY_TOTAL),
    Metric("exercise_minutes", "min", ExerciseSessionRecord::class, ExerciseSessionRecord.EXERCISE_DURATION_TOTAL), Metric("flights_climbed", "floors", FloorsClimbedRecord::class, FloorsClimbedRecord.FLOORS_CLIMBED_TOTAL),
    Metric("heart_rate", "per minute", HeartRateRecord::class, average = listOf(HeartRateRecord.BPM_AVG, HeartRateRecord.BPM_MIN, HeartRateRecord.BPM_MAX)),
    Metric("resting_heart_rate", "per minute", RestingHeartRateRecord::class, average = listOf(RestingHeartRateRecord.BPM_AVG, RestingHeartRateRecord.BPM_MIN, RestingHeartRateRecord.BPM_MAX)),
    Metric("heart_rate_variability", "ms", HeartRateVariabilityRmssdRecord::class, each = { (it as HeartRateVariabilityRmssdRecord).time to it.heartRateVariabilityMillis }),
    Metric("oxygen", "%", OxygenSaturationRecord::class, each = { (it as OxygenSaturationRecord).time to it.percentage.value }),
    Metric("respiratory_rate", "per minute", RespiratoryRateRecord::class, each = { (it as RespiratoryRateRecord).time to it.rate }),
    Metric("vo2max", "ml/kg/min", Vo2MaxRecord::class, each = { (it as Vo2MaxRecord).time to it.vo2MillilitersPerMinuteKilogram }),
    Metric("weight", "kg", WeightRecord::class, each = { (it as WeightRecord).time to it.weight.inKilograms }, write = { v, t, z -> WeightRecord(t, z, Mass.kilograms(v), Metadata.manualEntry()) }),
    Metric("height", "cm", HeightRecord::class, each = { (it as HeightRecord).time to it.height.inMeters * 100 }, write = { v, t, z -> HeightRecord(t, z, Length.meters(v / 100), Metadata.manualEntry()) }),
    Metric("body_fat", "%", BodyFatRecord::class, each = { (it as BodyFatRecord).time to it.percentage.value }, write = { v, t, z -> BodyFatRecord(t, z, Percentage(v), Metadata.manualEntry()) }),
    Metric("body_temperature", "°C", BodyTemperatureRecord::class, each = { (it as BodyTemperatureRecord).time to it.temperature.inCelsius }, write = { v, t, z -> BodyTemperatureRecord(t, z, Metadata.manualEntry(), Temperature.celsius(v)) }),
    Metric("blood_glucose", "mg/dL", BloodGlucoseRecord::class, each = { (it as BloodGlucoseRecord).time to it.level.inMilligramsPerDeciliter }, write = { v, t, z -> BloodGlucoseRecord(t, z, Metadata.manualEntry(), BloodGlucose.milligramsPerDeciliter(v)) }),
    Metric("water", "ml", HydrationRecord::class, HydrationRecord.VOLUME_TOTAL, write = { v, t, z -> HydrationRecord(t, z, t.plusSeconds(1), z, Volume.milliliters(v), Metadata.manualEntry()) }),
    Metric("eaten_energy", "kcal", NutritionRecord::class, NutritionRecord.ENERGY_TOTAL, write = { v, t, z -> NutritionRecord(t, z, t.plusSeconds(1), z, Metadata.manualEntry(), energy = Energy.kilocalories(v)) }),
    Metric("protein", "g", NutritionRecord::class, NutritionRecord.PROTEIN_TOTAL, write = { v, t, z -> NutritionRecord(t, z, t.plusSeconds(1), z, Metadata.manualEntry(), protein = Mass.grams(v)) }),
    Metric("caffeine", "g", NutritionRecord::class, NutritionRecord.CAFFEINE_TOTAL, write = { v, t, z -> NutritionRecord(t, z, t.plusSeconds(1), z, Metadata.manualEntry(), caffeine = Mass.grams(v)) }),
)

/** For the manifest and the panel of Android: everything that may be asked for. */
private fun healthTools(phone: Phone): List<Tool> {
    fun client(): HealthConnectClient = when (HealthConnectClient.getSdkStatus(phone.context)) {
        HealthConnectClient.SDK_AVAILABLE -> HealthConnectClient.getOrCreate(phone.context)
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> throw Failure("Health Connect is not installed on this phone, or too old. Tell the user to install it from their app store; do not try again.")
        else -> throw Failure("There is no Health Connect on this phone. Tell the user; do not try again.")
    }
    suspend fun allow(c: HealthConnectClient, vararg p: String) {
        if (c.permissionController.getGrantedPermissions().containsAll(p.toSet())) return
        phone.permits.askHealth(p.toSet())
        if (p.first() !in c.permissionController.getGrantedPermissions()) throw Failure("The user has not allowed this. They can change it: Health Connect, App permissions, coding.")
    }
    fun round(v: Double) = (if (abs(v) < 10) "%.2f" else "%.1f").format(Locale.ENGLISH, v).trimEnd('0').trimEnd('.')
    suspend fun <T : Record> all(c: HealthConnectClient, k: KClass<T>, t: Moment.Span): List<T> {
        val out = ArrayList<T>()
        var token: String? = null
        do {
            val r = c.readRecords(ReadRecordsRequest(k, TimeRangeFilter.between(t.from.toInstant(), t.to.toInstant()), pageSize = 1000, pageToken = token))
            out += r.records
            token = r.pageToken
        } while (token != null && out.size < 20_000)
        return out
    }
    fun hours(i: List<Pair<Instant, Instant>>): Double {
        var sum = 0L
        var end = Instant.MIN
        for ((a, b) in i.sortedBy { it.first }) if (b > end) {
            sum += Duration.between(maxOf(a, end), b).seconds
            end = b
        }
        return sum / 3600.0
    }
    suspend fun sleep(c: HealthConnectClient, t: Moment.Span): String {
        val names = mapOf(SleepSessionRecord.STAGE_TYPE_AWAKE to "awake", SleepSessionRecord.STAGE_TYPE_AWAKE_IN_BED to "awake", SleepSessionRecord.STAGE_TYPE_OUT_OF_BED to "awake", SleepSessionRecord.STAGE_TYPE_LIGHT to "light", SleepSessionRecord.STAGE_TYPE_DEEP to "deep", SleepSessionRecord.STAGE_TYPE_REM to "REM", SleepSessionRecord.STAGE_TYPE_SLEEPING to "asleep")
        // A night belongs to the day on which it ends; two devices may both have watched it.
        val nights = java.util.TreeMap<LocalDate, java.util.TreeMap<String, ArrayList<Pair<Instant, Instant>>>>()
        for (s in all(c, SleepSessionRecord::class, t)) {
            val k = nights.getOrPut(s.endTime.plusSeconds(6 * 3600).atZone(ZoneId.systemDefault()).toLocalDate()) { java.util.TreeMap() }
            if (s.stages.isEmpty()) k.getOrPut("asleep") { ArrayList() } += s.startTime to s.endTime
            for (x in s.stages) k.getOrPut(names[x.stage] ?: "asleep") { ArrayList() } += x.startTime to x.endTime
        }
        return nights.entries.joinToString("\n") { (day, k) ->
            val asleep = k.filterKeys { it != "awake" }.values.flatten().ifEmpty { k.values.flatten() }
            "Night to $day: asleep ${round(hours(asleep))} h, from ${Moment.write(asleep.minOf { it.first }.toEpochMilli())} to ${Moment.write(asleep.maxOf { it.second }.toEpochMilli())}" + k.entries.joinToString("") { (n, i) -> ", $n ${round(hours(i))} h" }
        }
    }
    suspend fun workouts(c: HealthConnectClient, t: Moment.Span): String {
        val names = mapOf(ExerciseSessionRecord.EXERCISE_TYPE_RUNNING to "running", ExerciseSessionRecord.EXERCISE_TYPE_WALKING to "walking", ExerciseSessionRecord.EXERCISE_TYPE_BIKING to "cycling", ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL to "swimming", ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER to "swimming", ExerciseSessionRecord.EXERCISE_TYPE_HIKING to "hiking", ExerciseSessionRecord.EXERCISE_TYPE_YOGA to "yoga", ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING to "strength", ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING to "intervals", ExerciseSessionRecord.EXERCISE_TYPE_SOCCER to "football", ExerciseSessionRecord.EXERCISE_TYPE_BASKETBALL to "basketball", ExerciseSessionRecord.EXERCISE_TYPE_TENNIS to "tennis", ExerciseSessionRecord.EXERCISE_TYPE_DANCING to "dance", ExerciseSessionRecord.EXERCISE_TYPE_ROWING to "rowing", ExerciseSessionRecord.EXERCISE_TYPE_ELLIPTICAL to "elliptical", ExerciseSessionRecord.EXERCISE_TYPE_BOXING to "boxing")
        return all(c, ExerciseSessionRecord::class, t).joinToString("\n") { x -> "${Moment.write(x.startTime.toEpochMilli())}: ${x.title ?: names[x.exerciseType] ?: "workout"}, ${round(Duration.between(x.startTime, x.endTime).seconds / 60.0)} min" }
    }
    suspend fun values(c: HealthConnectClient, m: Metric, t: Moment.Span, by: String): List<String> {
        fun line(at: ZonedDateTime, r: AggregationResult): String? {
            val day = Moment.write(at.toInstant().toEpochMilli(), day = by != "hour")
            if (m.sum != null) return amount(r[m.sum])?.let { "$day: ${round(it)} ${m.says}" }
            val (a, l, h) = m.average.map { amount(r[it]) ?: return null }
            return "$day: ${round(a)} ${m.says}" + if (l == h) "" else " on average, from ${round(l)} to ${round(h)}"
        }
        if (m.each == null || m.sum != null) {
            val what = m.sum?.let(::setOf) ?: m.average.toSet()
            if (by == "hour") return c.aggregateGroupByDuration(AggregateGroupByDurationRequest(what, TimeRangeFilter.between(t.from.toInstant(), t.to.toInstant()), Duration.ofHours(1))).mapNotNull { line(it.startTime.atZone(ZoneId.systemDefault()), it.result) }
            val step = when (by) { "week" -> Period.ofDays(7); "month" -> Period.ofMonths(1); else -> Period.ofDays(1) }
            return c.aggregateGroupByPeriod(AggregateGroupByPeriodRequest(what, TimeRangeFilter.between(t.from.toLocalDate().atStartOfDay(), t.to.toLocalDateTime()), step)).mapNotNull { line(it.startTime.atZone(ZoneId.systemDefault()), it.result) }
        }
        val start = t.from.toLocalDate()
        return all(c, m.type, t).map(m.each).groupBy { (at, _) ->
            val z = at.atZone(ZoneId.systemDefault())
            when (by) {
                "hour" -> z.withMinute(0).withSecond(0).withNano(0)
                "week" -> start.plusDays((z.toLocalDate().toEpochDay() - start.toEpochDay()) / 7 * 7).atStartOfDay(z.zone)
                "month" -> z.toLocalDate().withDayOfMonth(1).atStartOfDay(z.zone)
                else -> z.toLocalDate().atStartOfDay(z.zone)
            }
        }.toSortedMap().map { (at, x) ->
            val v = x.map { it.second }
            "${Moment.write(at.toInstant().toEpochMilli(), day = by != "hour")}: ${round(v.average())} ${m.says}" + if (v.size == 1 || v.min() == v.max()) "" else " on average, from ${round(v.min())} to ${round(v.max())}"
        }
    }
    val nothing = "Nothing is there for this time. No app on this phone has written such data into Health Connect."
    val writes = METRICS.filter { it.write != null }
    val thing = { j: Json -> j["metric"].string?.replace('_', ' ') }
    return listOf(
        Tool("health_read", Kit.health, "Read the user's health data from Health Connect for a span of time.", schema(mapOf(
            "metric" to choice("What", METRICS.map { it.name } + listOf("sleep", "workouts")), "from" to text("From when, such as 2026-12-17; a week ago if left out"), "to" to text("Until when; now if left out"), "by" to choice("One value for each of these; day if left out", listOf("hour", "day", "week", "month"))), "metric"),
            "Looked into Health:", "Looking into Health:", "looked into Health", "looked into Health # times", thing) { j ->
            val name = need(j, "metric")
            val t = Moment.span(j, 7, back = true)
            val m = METRICS.find { it.name == name }
            val type = when { name == "sleep" -> SleepSessionRecord::class; name == "workouts" -> ExerciseSessionRecord::class; m != null -> m.type; else -> throw Failure("There is no \"$name\". There are: ${METRICS.joinToString(", ") { it.name }}, sleep, workouts.") }
            val c = client()
            // What is older than a month before the first use has to be allowed by itself.
            val old = if (t.from.isBefore(ZonedDateTime.now().minusDays(29))) arrayOf(HealthPermission.PERMISSION_READ_HEALTH_DATA_HISTORY) else emptyArray()
            allow(c, HealthPermission.getReadPermission(type), *old)
            val s = if (name == "sleep") sleep(c, t) else if (name == "workouts") workouts(c, t) else values(c, m!!, t, j["by"].string ?: "day").takeLast(400).joinToString("\n")
            ToolResult(s.ifEmpty { nothing })
        },
        Tool("health_write", Kit.health, "Write a value into the user's health data in Health Connect, when they ask for it.", schema(mapOf(
            "metric" to choice("What", writes.map { it.name }), "value" to number("How much: ${writes.joinToString(", ") { "${it.name} in ${it.says}" }}"), "at" to text("When; now if left out")), "metric", "value"),
            "Wrote into Health:", "Writing into Health:", "wrote into Health", "wrote into Health # times", thing) { j ->
            val name = need(j, "metric")
            val m = writes.find { it.name == name }
            val v = j["value"].number
            if (m == null || v == null) throw Failure("This cannot be written. Possible are: ${writes.joinToString(", ") { it.name }}, each with a number.")
            val at = j["at"].string?.takeIf { it.isNotBlank() }?.let { Moment.read(it).at.toInstant() } ?: Instant.now().minusSeconds(2)
            val c = client()
            allow(c, HealthPermission.getWritePermission(m.type))
            c.insertRecords(listOf(m.write!!(v, at, ZoneId.systemDefault().rules.getOffset(at))))
            ToolResult("Written: $name ${round(v)} ${m.says}, ${Moment.write(at.toEpochMilli())}.")
        },
    )
}

// ---- places and weather --------------------------------------------------------------------------------------------

private class Spot(val name: String, val lat: Double, val lon: Double, val within: Float? = null) {
    fun far(lat2: Double, lon2: Double) = FloatArray(1).also { Location.distanceBetween(lat, lon, lat2, lon2, it) }[0].toDouble()
}

private fun placeTools(phone: Phone): List<Tool> {
    suspend fun get(url: String, vararg q: Pair<String, String>): Json {
        val u = url.toHttpUrl().newBuilder().apply { for ((k, v) in q) addQueryParameter(k, v) }.build()
        return Http.open.ask(Request.Builder().url(u).header("User-Agent", Http.AGENT).header("Accept-Language", Locale.getDefault().toLanguageTag()).build()) { r ->
            if (r.code == 429) throw Failure("This service has too much to do right now. Try it later.")
            Json.orNull(r.body.string()) ?: throw Failure("The service answered ${r.code}.")
        }
    }

    @SuppressLint("MissingPermission")
    suspend fun here(): Location {
        if (!phone.permits.ask(Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION)) throw Failure("The user has not allowed this app to know where they are. Ask them for the place, or they can change it: Settings of Android, Apps, coding, Permissions, Location.")
        val m = phone.context.getSystemService(LocationManager::class.java)
        if (!m.isLocationEnabled) throw Failure("Location is turned off on this phone. Ask the user for the place, or to turn it on.")
        val exact = phone.permits.has(Manifest.permission.ACCESS_FINE_LOCATION)
        val ways = listOf(LocationManager.FUSED_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.GPS_PROVIDER).filter { m.isProviderEnabled(it) && (exact || it != LocationManager.GPS_PROVIDER) }
        ways.mapNotNull { m.getLastKnownLocation(it) }.maxByOrNull { it.time }?.takeIf { System.currentTimeMillis() - it.time < 120_000 }?.let { return it }
        for (w in ways) {
            val l = withTimeoutOrNull(12_000) {
                suspendCancellableCoroutine<Location?> { c ->
                    val stop = CancellationSignal()
                    c.invokeOnCancellation { stop.cancel() }
                    m.getCurrentLocation(w, stop, phone.context.mainExecutor) { if (c.isActive) c.resume(it) }
                }
            }
            if (l != null) return l
        }
        return ways.mapNotNull { m.getLastKnownLocation(it) }.maxByOrNull { it.time } ?: throw Failure("This phone could not find out where it is.")
    }

    /** A place by its name, or where the phone is. */
    suspend fun locate(name: String?): Spot {
        if (name.isNullOrBlank()) {
            val l = here()
            val near = try { get("https://nominatim.openstreetmap.org/reverse", "lat" to "${l.latitude}", "lon" to "${l.longitude}", "format" to "jsonv2", "zoom" to "18")["display_name"].string } catch (_: java.io.IOException) { null } catch (_: Failure) { null }
            return Spot(near ?: "${l.latitude}, ${l.longitude}", l.latitude, l.longitude, l.accuracy)
        }
        val r = get("https://geocoding-api.open-meteo.com/v1/search", "name" to name.trim(), "count" to "1", "language" to Locale.getDefault().language)["results"].array.firstOrNull() ?: Json.Null
        return Spot(listOfNotNull(r["name"].string, r["admin1"].string, r["country"].string).joinToString(", "), r["latitude"].number ?: throw Failure("No place named \"$name\" was found. Try the name of the nearest town alone."), r["longitude"].number ?: 0.0)
    }

    return listOf(
        Tool("current_place", Kit.places, "Where the user is right now: address and coordinates.", schema(emptyMap()), "Looked where you are", "Looking where you are", "looked where you are", "looked where you are # times") {
            val p = locate(null)
            ToolResult("${p.name}\n${p.lat}, ${p.lon}, within ${p.within?.toInt() ?: "?"} m")
        },
        Tool("find_places", Kit.places, "Find shops, cafés, addresses and other places on the map (OpenStreetMap), near the user or near a town. For a kind of place use one plain English word, such as cafe, pharmacy or supermarket; for a certain one its name.", schema(mapOf("query" to text("What to look for"), "near" to text("The town or district; where the user is if left out")), "query"),
            "Looked on the map for", "Looking on the map for", "looked on the map", "looked on the map # times", { it["query"].string }) { j ->
            val p = locate(j["near"].string)
            suspend fun search(d: Double) = get("https://nominatim.openstreetmap.org/search", "q" to need(j, "query"), "format" to "jsonv2", "limit" to "15", "extratags" to "1", "bounded" to "1", "viewbox" to "${p.lon - d * 1.6},${p.lat + d},${p.lon + d * 1.6},${p.lat - d}").array
            // Some three kilometres around, and thirty if there is nothing.
            val found = search(0.03).ifEmpty { search(0.3) }.mapNotNull { i ->
                val far = p.far(i["lat"].string?.toDoubleOrNull() ?: return@mapNotNull null, i["lon"].string?.toDoubleOrNull() ?: return@mapNotNull null)
                val x = i["extratags"]
                far to "${i["name"].string?.ifEmpty { null } ?: i["type"].string ?: "?"}, ${if (far < 1000) "${far.toInt()} m" else "${Math.round(far / 100) / 10.0} km"}\n${i["display_name"].string ?: ""}" + listOf("phone", "opening_hours", "website").mapNotNull { x[it].string }.joinToString("") { "\n$it" }
            }.sortedBy { it.first }
            ToolResult(if (found.isEmpty()) "Nothing was found near ${p.name}." else "Near ${p.name}:\n\n" + found.joinToString("\n\n") { it.second })
        },
        Tool("weather", Kit.places, "The weather now and in the next days.", schema(mapOf("place" to text("The town; where the user is if left out"), "days" to number("How many days, up to 14; 3 if left out"))),
            "Looked up the weather", "Looking up the weather", "looked up the weather", "looked up the weather # times", { j -> j["place"].string?.takeIf { it.isNotBlank() }?.let { "in $it" } }) { j ->
            val p = locate(j["place"].string)
            val w = get("https://api.open-meteo.com/v1/forecast", "latitude" to "${p.lat}", "longitude" to "${p.lon}", "timezone" to "auto", "forecast_days" to "${(j["days"].int ?: 3).coerceIn(1, 14)}",
                "current" to "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m", "daily" to "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset", "hourly" to "temperature_2m,precipitation_probability,weather_code")
            ToolResult(weather(p.name, w))
        },
    )
}

fun weather(place: String, w: Json): String {
    fun sky(c: Json) = when (c.int ?: -1) { 0 -> "clear"; 1, 2 -> "partly cloudy"; 3 -> "cloudy"; 45, 48 -> "fog"; in 51..57 -> "drizzle"; in 61..67 -> "rain"; in 71..77, 85, 86 -> "snow"; in 80..82 -> "showers"; in 95..99 -> "thunderstorm"; else -> "unknown" }
    fun s(j: Json?) = j?.number?.let { "%.1f".format(Locale.ENGLISH, it).removeSuffix(".0") } ?: "?"
    val (c, d, h) = listOf(w["current"], w["daily"], w["hourly"])
    if (c.isNull) throw Failure("The weather service did not answer: ${w["reason"].string ?: "no reason given"}.")
    fun of(k: String, i: Int) = d[k].array.getOrNull(i)
    var out = "$place, ${c["time"].string ?: ""}: ${sky(c["weather_code"])}, ${s(c["temperature_2m"])} °C, feels like ${s(c["apparent_temperature"])} °C, humidity ${s(c["relative_humidity_2m"])} %, wind ${s(c["wind_speed_10m"])} km/h\n"
    d["time"].array.forEachIndexed { i, day -> out += "\n${day.string ?: ""}: ${sky(of("weather_code", i) ?: Json.Null)}, ${s(of("temperature_2m_min", i))} to ${s(of("temperature_2m_max", i))} °C, rain ${s(of("precipitation_sum", i))} mm (${s(of("precipitation_probability_max", i))} %), wind up to ${s(of("wind_speed_10m_max", i))} km/h, sun ${of("sunrise", i)?.string?.takeLast(5) ?: ""}–${of("sunset", i)?.string?.takeLast(5) ?: ""}" }
    val hours = h["time"].array
    return out + "\n\nToday by the hour: " + (0 until minOf(24, hours.size) step 3).joinToString(", ") { "${hours[it].string?.takeLast(5) ?: ""} ${s(h["temperature_2m"].array.getOrNull(it))}° ${s(h["precipitation_probability"].array.getOrNull(it))}%" }
}
