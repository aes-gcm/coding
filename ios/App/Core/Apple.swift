// What the phone itself knows and can do, for a model: events, reminders, Health, places, weather, notifications. iOS asks
// the user before the first use of each.
import CoreLocation
import EventKit
import Foundation
import HealthKit
import MapKit
import UserNotifications

private let store = EKEventStore()

private func allowed(_ what: EKEntityType) async throws {
    let yes = what == .event ? try await store.requestFullAccessToEvents() : try await store.requestFullAccessToReminders()
    guard yes else { throw Failure("The user has not allowed this app to use the \(what == .event ? "calendar" : "reminders"). They can change it: Settings of iOS, Apps, coding.") }
}

private func calendar(_ name: String?, _ what: EKEntityType) throws -> EKCalendar {
    let all = store.calendars(for: what)
    if let name, !name.isEmpty {
        guard let c = all.first(where: { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }) else { throw Failure("There is no \(what == .event ? "calendar" : "list") \"\(name)\". There are: \(all.map(\.title).joined(separator: ", ")).") }
        return c
    }
    guard let c = (what == .event ? store.defaultCalendarForNewEvents : store.defaultCalendarForNewReminders()) ?? all.first(where: \.allowsContentModifications) else { throw Failure("There is no place for it on this iPhone.") }
    return c
}

// ---- events ----------------------------------------------------------------------------------------------

func calendarTools() -> [Tool] {
    let fields: [String: JSON] = ["title": text("What it is"), "start": text("When it begins, such as 2026-12-24T15:00, or 2026-12-24 for a whole day"), "end": text("When it ends; an hour later if left out"), "location": text("Where"), "notes": text("Notes"), "url": text("An address to open"),
                                  "alert_minutes": number("Remind this many minutes before; -1 for not at all"), "repeat": choice("How often it comes again", ["none", "daily", "weekly", "monthly", "yearly"]), "calendar": text("The name of the calendar, if not the usual one")]
    func show(_ e: EKEvent) -> String {
        var s = "[\(e.calendarItemIdentifier)\(e.hasRecurrenceRules ? "@\(Int(e.occurrenceDate.timeIntervalSince1970))" : "")] \(Moment.write(e.startDate, day: e.isAllDay))"
        s += e.isAllDay ? (Calendar.current.isDate(e.startDate, inSameDayAs: e.endDate) ? ", all day" : " to \(Moment.write(e.endDate, day: true)), all day") : " to \(Moment.write(e.endDate))"
        s += ": \(e.title ?? "")"
        if let l = e.location, !l.isEmpty { s += ", at \(l)" }
        if e.hasRecurrenceRules { s += ", repeats" }
        s += " (\(e.calendar.title))"
        if let n = e.notes, !n.isEmpty { s += "\n   \(n.prefix(300))" }
        return s
    }
    /// One time of an event that repeats has its own time behind the id.
    func find(_ id: String) throws -> EKEvent {
        let p = id.trimmingCharacters(in: .init(charactersIn: "[] ")).split(separator: "@")
        guard let i = p.first, let e = store.calendarItem(withIdentifier: String(i)) as? EKEvent else { throw Failure("There is no event with this id. List the events again.") }
        guard p.count == 2, let t = Double(p[1]) else { return e }
        let d = Date(timeIntervalSince1970: t)
        return store.events(matching: store.predicateForEvents(withStart: d.addingTimeInterval(-86400), end: d.addingTimeInterval(86400), calendars: [e.calendar])).first { $0.calendarItemIdentifier == e.calendarItemIdentifier && abs($0.occurrenceDate.timeIntervalSince(d)) < 1 } ?? e
    }
    func fill(_ e: EKEvent, _ j: JSON) throws {
        if let t = j["title"].string { e.title = t }
        if let s = j["start"].string {
            let r = try Moment.read(s), long = e.startDate.map { e.endDate.timeIntervalSince($0) } ?? 3600
            (e.startDate, e.isAllDay) = (r.date, r.day)
            e.endDate = r.date.addingTimeInterval(r.day ? 0 : max(long, 60))
        }
        if let s = j["end"].string {
            let r = try Moment.read(s)
            e.endDate = r.date
        }
        guard e.endDate >= e.startDate else { throw Failure("The end is before the beginning.") }
        if let l = j["location"].string { e.location = l }
        if let n = j["notes"].string { e.notes = n }
        if let u = j["url"].string { e.url = URL(string: u) }
        if let m = j["alert_minutes"].number { e.alarms = m < 0 ? nil : [EKAlarm(relativeOffset: -m * 60)] }
        if let r = j["repeat"].string {
            let often: [String: EKRecurrenceFrequency] = ["daily": .daily, "weekly": .weekly, "monthly": .monthly, "yearly": .yearly]
            e.recurrenceRules = often[r].map { [EKRecurrenceRule(recurrenceWith: $0, interval: 1, end: nil)] }
        }
        if let c = j["calendar"].string { e.calendar = try calendar(c, .event) }
    }
    let all = flag("For an event that repeats: also all later ones")
    return [
        Tool(name: "calendar_events", kit: .calendar, about: "The user's events in a span of time, with their ids.", input: schema(["from": text("From when; now if left out"), "to": text("Until when; a week later if left out"), "query": text("Only events with these words")]),
             done: "Looked into the calendar", now: "Looking into the calendar", one: "looked into the calendar", many: "looked into the calendar # times") { j in
            try await allowed(.event)
            let t = try Moment.span(j, days: 7), q = j["query"].string ?? ""
            let e = store.events(matching: store.predicateForEvents(withStart: t.start, end: t.end, calendars: nil)).filter { e in q.isEmpty || [e.title, e.location, e.notes].contains { $0?.localizedCaseInsensitiveContains(q) == true } }.sorted { $0.startDate < $1.startDate }
            return .init(text: e.isEmpty ? "No events from \(Moment.write(t.start)) to \(Moment.write(t.end))." : e.prefix(150).map(show).joined(separator: "\n"))
        },
        Tool(name: "calendar_add", kit: .calendar, about: "Add an event to the user's calendar.", input: schema(fields, ["title", "start"]), done: "Added to the calendar:", now: "Adding to the calendar:", one: "added an event", many: "added # events", object: { $0["title"].string }) { j in
            try await allowed(.event)
            _ = try need(j, "title")
            _ = try need(j, "start")
            let e = EKEvent(eventStore: store)
            e.calendar = try calendar(nil, .event)
            try fill(e, j)
            try store.save(e, span: .futureEvents, commit: true)
            return .init(text: "Added: \(show(e))")
        },
        Tool(name: "calendar_change", kit: .calendar, about: "Change an event. Only what is given changes.", input: schema(fields.merging(["id": text("Its id from calendar_events"), "all_later": all]) { $1 }, ["id"]), done: "Changed an event", now: "Changing an event", one: "changed an event", many: "changed # events") { j in
            try await allowed(.event)
            let e = try find(try need(j, "id"))
            try fill(e, j)
            try store.save(e, span: j["all_later"].bool ? .futureEvents : .thisEvent, commit: true)
            return .init(text: "Changed: \(show(e))")
        },
        Tool(name: "calendar_delete", kit: .calendar, about: "Delete an event.", input: schema(["id": text("Its id from calendar_events"), "all_later": all], ["id"]), done: "Deleted an event", now: "Deleting an event", one: "deleted an event", many: "deleted # events",
             asks: { j in (try? find(j["id"].string ?? "")).map { "Delete \"\($0.title ?? "")\", \(ToolBox.moment($0.startDate))?" } }) { j in
            try await allowed(.event)
            let e = try find(try need(j, "id")), title = e.title ?? ""
            try store.remove(e, span: j["all_later"].bool ? .futureEvents : .thisEvent, commit: true)
            return .init(text: "Deleted: \(title)")
        },
    ]
}

// ---- reminders ---------------------------------------------------------------------------------------------

func reminderTools() -> [Tool] {
    let fields: [String: JSON] = ["title": text("What to remember"), "due": text("When, such as 2026-12-24T15:00 or 2026-12-24; empty for no time"), "notes": text("Notes"), "list": text("The name of the list, if not the usual one"), "priority": choice("How important", ["none", "low", "medium", "high"])]
    func show(_ r: EKReminder) -> String {
        var s = "[\(r.calendarItemIdentifier)] \(r.isCompleted ? "(done) " : "")\(r.title ?? "")"
        if let d = r.dueDateComponents, let t = Calendar.current.date(from: d) { s += ", due \(Moment.write(t, day: d.hour == nil))" }
        s += " (\(r.calendar.title))"
        if let n = r.notes, !n.isEmpty { s += "\n   \(n.prefix(300))" }
        return s
    }
    func find(_ id: String) throws -> EKReminder {
        guard let r = store.calendarItem(withIdentifier: id.trimmingCharacters(in: .init(charactersIn: "[] "))) as? EKReminder else { throw Failure("There is no reminder with this id. List the reminders again.") }
        return r
    }
    func fill(_ r: EKReminder, _ j: JSON) throws {
        if let t = j["title"].string { r.title = t }
        if let n = j["notes"].string { r.notes = n }
        if let l = j["list"].string { r.calendar = try calendar(l, .reminder) }
        if let p = j["priority"].string { r.priority = ["high": 1, "medium": 5, "low": 9][p] ?? 0 }
        if let d = j["due"].string {
            r.alarms?.forEach(r.removeAlarm)
            if d.isEmpty { r.dueDateComponents = nil } else {
                let t = try Moment.read(d)
                r.dueDateComponents = Calendar.current.dateComponents(t.day ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: t.date)
                if !t.day { r.addAlarm(EKAlarm(absoluteDate: t.date)) }
            }
        }
        if case .bool(let done) = j["done"] { r.isCompleted = done }
    }
    return [
        Tool(name: "reminders_list", kit: .reminders, about: "The user's reminders, with their ids.", input: schema(["list": text("Only from this list"), "done": flag("Also those that are done")]),
             done: "Looked into the reminders", now: "Looking into the reminders", one: "looked into the reminders", many: "looked into the reminders # times") { j in
            try await allowed(.reminder)
            let lists = try j["list"].string.flatMap { $0.isEmpty ? nil : [try calendar($0, .reminder)] }
            let which = j["done"].bool ? store.predicateForReminders(in: lists) : store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: lists)
            // Only the ids cross over from the thread on which iOS answers.
            let ids: [String] = await withCheckedContinuation { c in store.fetchReminders(matching: which) { @Sendable r in c.resume(returning: (r ?? []).prefix(200).map(\.calendarItemIdentifier)) } }
            let lines = ids.compactMap { try? find($0) }.map(show)
            return .init(text: lines.isEmpty ? "No reminders. Lists: \(store.calendars(for: .reminder).map(\.title).joined(separator: ", "))." : lines.joined(separator: "\n"))
        },
        Tool(name: "reminder_add", kit: .reminders, about: "Add a reminder.", input: schema(fields, ["title"]), done: "Added a reminder:", now: "Adding a reminder:", one: "added a reminder", many: "added # reminders", object: { $0["title"].string }) { j in
            try await allowed(.reminder)
            _ = try need(j, "title")
            let r = EKReminder(eventStore: store)
            r.calendar = try calendar(nil, .reminder)
            try fill(r, j)
            try store.save(r, commit: true)
            return .init(text: "Added: \(show(r))")
        },
        Tool(name: "reminder_change", kit: .reminders, about: "Change a reminder, or mark it as done. Only what is given changes.", input: schema(fields.merging(["id": text("Its id from reminders_list"), "done": flag("Whether it is done")]) { $1 }, ["id"]), done: "Changed a reminder", now: "Changing a reminder", one: "changed a reminder", many: "changed # reminders") { j in
            try await allowed(.reminder)
            let r = try find(try need(j, "id"))
            try fill(r, j)
            try store.save(r, commit: true)
            return .init(text: "Changed: \(show(r))")
        },
        Tool(name: "reminder_delete", kit: .reminders, about: "Delete a reminder. To finish one, mark it as done instead.", input: schema(["id": text("Its id from reminders_list")], ["id"]), done: "Deleted a reminder", now: "Deleting a reminder", one: "deleted a reminder", many: "deleted # reminders",
             asks: { j in (try? find(j["id"].string ?? "")).map { "Delete the reminder \"\($0.title ?? "")\"?" } }) { j in
            try await allowed(.reminder)
            let r = try find(try need(j, "id")), title = r.title ?? ""
            try store.remove(r, commit: true)
            return .init(text: "Deleted: \(title)")
        },
    ]
}

// ---- Health ----------------------------------------------------------------------------------------------------

private struct Metric {
    let name: String, id: HKQuantityTypeIdentifier, unit: HKUnit, says: String
    /// Added up over a day, or the average of it.
    let sum: Bool
    var writes = false
}

func healthTools() -> [Tool] {
    let perMinute = HKUnit.count().unitDivided(by: .minute())
    let all: [Metric] = [
        .init(name: "steps", id: .stepCount, unit: .count(), says: "steps", sum: true), .init(name: "distance", id: .distanceWalkingRunning, unit: .meterUnit(with: .kilo), says: "km", sum: true),
        .init(name: "cycling_distance", id: .distanceCycling, unit: .meterUnit(with: .kilo), says: "km", sum: true), .init(name: "active_energy", id: .activeEnergyBurned, unit: .kilocalorie(), says: "kcal", sum: true),
        .init(name: "resting_energy", id: .basalEnergyBurned, unit: .kilocalorie(), says: "kcal", sum: true), .init(name: "exercise_minutes", id: .appleExerciseTime, unit: .minute(), says: "min", sum: true),
        .init(name: "flights_climbed", id: .flightsClimbed, unit: .count(), says: "floors", sum: true), .init(name: "heart_rate", id: .heartRate, unit: perMinute, says: "per minute", sum: false),
        .init(name: "resting_heart_rate", id: .restingHeartRate, unit: perMinute, says: "per minute", sum: false), .init(name: "heart_rate_variability", id: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), says: "ms", sum: false),
        .init(name: "oxygen", id: .oxygenSaturation, unit: .percent(), says: "of 1", sum: false), .init(name: "respiratory_rate", id: .respiratoryRate, unit: perMinute, says: "per minute", sum: false),
        .init(name: "vo2max", id: .vo2Max, unit: HKUnit(from: "ml/kg*min"), says: "ml/kg/min", sum: false), .init(name: "weight", id: .bodyMass, unit: .gramUnit(with: .kilo), says: "kg", sum: false, writes: true),
        .init(name: "height", id: .height, unit: .meterUnit(with: .centi), says: "cm", sum: false, writes: true), .init(name: "body_fat", id: .bodyFatPercentage, unit: .percent(), says: "of 1", sum: false, writes: true),
        .init(name: "body_temperature", id: .bodyTemperature, unit: .degreeCelsius(), says: "°C", sum: false, writes: true), .init(name: "blood_glucose", id: .bloodGlucose, unit: HKUnit(from: "mg/dL"), says: "mg/dL", sum: false, writes: true),
        .init(name: "water", id: .dietaryWater, unit: .literUnit(with: .milli), says: "ml", sum: true, writes: true), .init(name: "eaten_energy", id: .dietaryEnergyConsumed, unit: .kilocalorie(), says: "kcal", sum: true, writes: true),
        .init(name: "protein", id: .dietaryProtein, unit: .gram(), says: "g", sum: true, writes: true), .init(name: "caffeine", id: .dietaryCaffeine, unit: .gramUnit(with: .milli), says: "mg", sum: true, writes: true),
    ]
    let health = HKHealthStore()
    func allow(read: Set<HKObjectType>, write: Set<HKSampleType> = []) async throws {
        guard HKHealthStore.isHealthDataAvailable() else { throw Failure("There is no Health on this device.") }
        do { try await health.requestAuthorization(toShare: write, read: read) } catch {
            throw Failure(error.localizedDescription.contains("entitlement") ? "Health cannot be used: the certificate this app was signed with does not include it, or the signing app left it out. Tell the user; do not try again." : error.localizedDescription)
        }
    }
    func round(_ v: Double) -> String { v.formatted(.number.precision(.fractionLength(0 ... (abs(v) < 10 ? 2 : 1))).grouping(.never).locale(.init(identifier: "en_US"))) }

    func sleep(_ t: DateInterval) async throws -> String {
        let type = HKCategoryType(.sleepAnalysis)
        try await allow(read: [type])
        let s = try await HKSampleQueryDescriptor(predicates: [.categorySample(type: type, predicate: HKQuery.predicateForSamples(withStart: t.start, end: t.end))], sortDescriptors: [SortDescriptor(\.startDate)]).result(for: health)
        let names: [HKCategoryValueSleepAnalysis: String] = [.inBed: "in bed", .awake: "awake", .asleepCore: "core", .asleepDeep: "deep", .asleepREM: "REM", .asleepUnspecified: "asleep"]
        // A night belongs to the day on which it ends; two devices may both have watched it.
        var nights: [Date: [String: [DateInterval]]] = [:]
        for x in s { nights[Calendar.current.startOfDay(for: x.endDate.addingTimeInterval(6 * 3600)), default: [:]][HKCategoryValueSleepAnalysis(rawValue: x.value).flatMap { names[$0] } ?? "asleep", default: []].append(.init(start: x.startDate, end: x.endDate)) }
        func hours(_ i: [DateInterval]) -> Double {
            var sum = 0.0, end = Date.distantPast
            for x in i.sorted(by: { $0.start < $1.start }) where x.end > end {
                sum += x.end.timeIntervalSince(max(x.start, end))
                end = x.end
            }
            return sum / 3600
        }
        return nights.sorted { $0.key < $1.key }.map { day, k in
            let all = k.filter { !["in bed", "awake"].contains($0.key) }.values.flatMap { $0 }
            let span = (all.isEmpty ? k.values.flatMap { $0 } : all)
            return "Night to \(Moment.write(day, day: true)): asleep \(round(hours(all))) h, from \(Moment.write(span.map(\.start).min()!)) to \(Moment.write(span.map(\.end).max()!))" + k.sorted { $0.key < $1.key }.map { ", \($0.key) \(round(hours($0.value))) h" }.joined()
        }.joined(separator: "\n")
    }
    func workouts(_ t: DateInterval) async throws -> String {
        try await allow(read: [HKWorkoutType.workoutType(), HKQuantityType(.activeEnergyBurned), HKQuantityType(.distanceWalkingRunning)])
        let w = try await HKSampleQueryDescriptor(predicates: [.workout(HKQuery.predicateForSamples(withStart: t.start, end: t.end))], sortDescriptors: [SortDescriptor(\.startDate)]).result(for: health)
        let names: [HKWorkoutActivityType: String] = [.running: "running", .walking: "walking", .cycling: "cycling", .swimming: "swimming", .hiking: "hiking", .yoga: "yoga", .traditionalStrengthTraining: "strength", .functionalStrengthTraining: "strength", .highIntensityIntervalTraining: "intervals", .soccer: "football", .basketball: "basketball", .tennis: "tennis", .socialDance: "dance", .cardioDance: "dance", .rowing: "rowing", .elliptical: "elliptical", .boxing: "boxing"]
        return w.map { x in
            var s = "\(Moment.write(x.startDate)): \(names[x.workoutActivityType] ?? "workout"), \(round(x.duration / 60)) min"
            if let e = x.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity() { s += ", \(round(e.doubleValue(for: .kilocalorie()))) kcal" }
            if let d = x.statistics(for: HKQuantityType(.distanceWalkingRunning))?.sumQuantity() { s += ", \(round(d.doubleValue(for: .meterUnit(with: .kilo)))) km" }
            return s
        }.joined(separator: "\n")
    }
    let nothing = "Nothing is there for this time. Either there is no such data, or the user has not allowed reading it: iOS does not say which. They can look: Health, their picture, Apps, coding."
    return [
        Tool(name: "health_read", kit: .health, about: "Read the user's Health data for a span of time.", input: schema([
            "metric": choice("What", all.map(\.name) + ["sleep", "workouts"]), "from": text("From when, such as 2026-12-17; a week ago if left out"), "to": text("Until when; now if left out"), "by": choice("One value for each of these; day if left out", ["hour", "day", "week", "month"])], ["metric"]),
             done: "Looked into Health:", now: "Looking into Health:", one: "looked into Health", many: "looked into Health # times", object: { $0["metric"].string?.replacing("_", with: " ") }) { j in
            let name = try need(j, "metric"), t = try Moment.span(j, days: 7, back: true)
            if name == "sleep" || name == "workouts" {
                let s = name == "sleep" ? try await sleep(t) : try await workouts(t)
                return .init(text: s.isEmpty ? nothing : s)
            }
            guard let m = all.first(where: { $0.name == name }) else { throw Failure("There is no \"\(name)\". There are: \(all.map(\.name).joined(separator: ", ")), sleep, workouts.") }
            let type = HKQuantityType(m.id), c = Calendar.current
            try await allow(read: [type])
            let by = j["by"].string ?? "day", step: DateComponents = ["hour": DateComponents(hour: 1), "week": DateComponents(day: 7), "month": DateComponents(month: 1)][by] ?? DateComponents(day: 1)
            let q = HKStatisticsCollectionQueryDescriptor(predicate: .quantitySample(type: type, predicate: HKQuery.predicateForSamples(withStart: t.start, end: t.end)), options: m.sum ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax], anchorDate: c.startOfDay(for: t.start), intervalComponents: step)
            var lines: [String] = []
            try await q.result(for: health).enumerateStatistics(from: t.start, to: t.end) { s, _ in
                let day = Moment.write(s.startDate, day: by != "hour")
                if let v = s.sumQuantity() { lines.append("\(day): \(round(v.doubleValue(for: m.unit))) \(m.says)") } else if let v = s.averageQuantity(), let lo = s.minimumQuantity(), let hi = s.maximumQuantity() {
                    let (a, l, h) = (round(v.doubleValue(for: m.unit)), round(lo.doubleValue(for: m.unit)), round(hi.doubleValue(for: m.unit)))
                    lines.append("\(day): \(a) \(m.says)" + (l == h ? "" : " on average, from \(l) to \(h)"))
                }
            }
            return .init(text: lines.isEmpty ? nothing : lines.suffix(400).joined(separator: "\n"))
        },
        Tool(name: "health_write", kit: .health, about: "Write a value into the user's Health data, when they ask for it.", input: schema([
            "metric": choice("What", all.filter(\.writes).map(\.name)), "value": number("How much: \(all.filter(\.writes).map { "\($0.name) in \($0.says)" }.joined(separator: ", "))"), "at": text("When; now if left out")], ["metric", "value"]),
             done: "Wrote into Health:", now: "Writing into Health:", one: "wrote into Health", many: "wrote into Health # times", object: { $0["metric"].string?.replacing("_", with: " ") }) { j in
            let name = try need(j, "metric")
            guard let m = all.first(where: { $0.name == name && $0.writes }), let v = j["value"].number else { throw Failure("This cannot be written. Possible are: \(all.filter(\.writes).map(\.name).joined(separator: ", ")), each with a number.") }
            let type = HKQuantityType(m.id), at = try j["at"].string.map { try Moment.read($0).date } ?? .now
            try await allow(read: [type], write: [type])
            guard health.authorizationStatus(for: type) == .sharingAuthorized else { throw Failure("The user has not allowed writing this. They can change it: Health, their picture, Apps, coding.") }
            try await health.save(HKQuantitySample(type: type, quantity: .init(unit: m.unit, doubleValue: v), start: at, end: at))
            return .init(text: "Written: \(name) \(round(v)) \(m.says), \(Moment.write(at)).")
        },
    ]
}

// ---- places and weather --------------------------------------------------------------------------------------------

/// Where the phone is, asked once.
private final class Here: NSObject, CLLocationManagerDelegate {
    private let m = CLLocationManager()
    private var waits: CheckedContinuation<CLLocation, any Error>?
    private static var now: Here?

    static func find() async throws -> CLLocation {
        let h = Here()
        now = h
        defer { now = nil }
        return try await withCheckedThrowingContinuation { c in
            h.waits = c
            h.m.delegate = h
            h.m.desiredAccuracy = kCLLocationAccuracyHundredMeters
            if h.m.authorizationStatus == .notDetermined { h.m.requestWhenInUseAuthorization() } else { h.go() }
        }
    }
    private func go() {
        switch m.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: m.requestLocation()
        case .notDetermined: break
        default: end(.failure(Failure("The user has not allowed this app to know where they are. Ask them for the place, or they can change it: Settings of iOS, Apps, coding, Location.")))
        }
    }
    private func end(_ r: Result<CLLocation, any Error>) {
        waits?.resume(with: r)
        waits = nil
    }
    func locationManagerDidChangeAuthorization(_: CLLocationManager) { go() }
    func locationManager(_: CLLocationManager, didUpdateLocations l: [CLLocation]) { if let l = l.last { end(.success(l)) } }
    func locationManager(_: CLLocationManager, didFailWithError _: any Error) { end(.failure(Failure("This iPhone could not find out where it is."))) }
}

@concurrent private nonisolated func address(_ l: CLLocation) async -> String? {
    let near = try? await MKReverseGeocodingRequest(location: l)?.mapItems.first
    return near?.address?.fullAddress ?? near?.name
}

func placeTools() -> [Tool] {
    func get(_ url: String, _ q: [String: String]) async throws -> JSON {
        var c = URLComponents(string: url)!
        c.queryItems = q.sorted { $0.key < $1.key }.map { .init(name: $0.key, value: $0.value) }
        return try JSON.parse(try await Web.session.data(from: c.url!).0)
    }
    /// A place by its name, or where the phone is.
    func locate(_ name: String?) async throws -> (name: String, at: CLLocation) {
        guard let name, !name.isEmpty else {
            let l = try await Here.find()
            return (await address(l) ?? "\(l.coordinate.latitude), \(l.coordinate.longitude)", l)
        }
        let r = try await get("https://geocoding-api.open-meteo.com/v1/search", ["name": name, "count": "1", "language": Locale.current.language.languageCode?.identifier ?? "en"])["results"].array.first ?? .null
        guard let a = r["latitude"].number, let b = r["longitude"].number else { throw Failure("No place named \"\(name)\" was found. Try the name of the nearest town alone.") }
        return ([r["name"].string, r["admin1"].string, r["country"].string].compactMap { $0 }.joined(separator: ", "), CLLocation(latitude: a, longitude: b))
    }
    return [
        Tool(name: "current_place", kit: .places, about: "Where the user is right now: address and coordinates.", input: schema([:]), done: "Looked where you are", now: "Looking where you are", one: "looked where you are", many: "looked where you are # times") { _ in
            let p = try await locate(nil)
            return .init(text: "\(p.name)\n\(p.at.coordinate.latitude), \(p.at.coordinate.longitude), within \(Int(p.at.horizontalAccuracy)) m")
        },
        Tool(name: "find_places", kit: .places, about: "Find shops, cafés, addresses and other places on the map, near the user or near a town.", input: schema(["query": text("What to look for"), "near": text("The town or district; where the user is if left out")], ["query"]),
             done: "Looked on the map for", now: "Looking on the map for", one: "looked on the map", many: "looked on the map # times", object: { $0["query"].string }) { j in
            let p = try await locate(j["near"].string), r = MKLocalSearch.Request()
            r.naturalLanguageQuery = try need(j, "query")
            r.region = .init(center: p.at.coordinate, latitudinalMeters: 6000, longitudinalMeters: 6000)
            let found = try await MKLocalSearch(request: r).start().mapItems.prefix(12).map { i in
                let far = i.location.distance(from: p.at)
                return "\(i.name ?? "?"), \(far < 1000 ? "\(Int(far)) m" : "\((far / 100).rounded() / 10) km")\n\(i.address?.fullAddress ?? "")" + (i.phoneNumber.map { "\n\($0)" } ?? "") + (i.url.map { "\n\($0.absoluteString)" } ?? "")
            }
            return .init(text: found.isEmpty ? "Nothing was found near \(p.name)." : "Near \(p.name):\n\n" + found.joined(separator: "\n\n"))
        },
        Tool(name: "weather", kit: .places, about: "The weather now and in the next days.", input: schema(["place": text("The town; where the user is if left out"), "days": number("How many days, up to 14; 3 if left out")]),
             done: "Looked up the weather", now: "Looking up the weather", one: "looked up the weather", many: "looked up the weather # times", object: { $0["place"].string.flatMap { $0.isEmpty ? nil : "in \($0)" } }) { j in
            let p = try await locate(j["place"].string)
            let w = try await get("https://api.open-meteo.com/v1/forecast", ["latitude": "\(p.at.coordinate.latitude)", "longitude": "\(p.at.coordinate.longitude)", "timezone": "auto", "forecast_days": "\(min(14, max(1, j["days"].int ?? 3)))",
                "current": "temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m", "daily": "weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,sunrise,sunset", "hourly": "temperature_2m,precipitation_probability,weather_code"])
            let sky: (JSON) -> String = { c in
                switch c.int ?? -1 {
                case 0: "clear"
                case 1, 2: "partly cloudy"
                case 3: "cloudy"
                case 45, 48: "fog"
                case 51 ... 57: "drizzle"
                case 61 ... 67: "rain"
                case 71 ... 77, 85, 86: "snow"
                case 80 ... 82: "showers"
                case 95 ... 99: "thunderstorm"
                default: "unknown"
                }
            }
            func s(_ j: JSON) -> String { j.number.map { $0.formatted(.number.precision(.fractionLength(0 ... 1)).locale(.init(identifier: "en_US"))) } ?? "?" }
            let c = w["current"], d = w["daily"], h = w["hourly"]
            guard !c.isNull else { throw Failure("The weather service did not answer: \(w["reason"].string ?? "no reason given").") }
            var out = "\(p.name), \(c["time"].string ?? ""): \(sky(c["weather_code"])), \(s(c["temperature_2m"])) °C, feels like \(s(c["apparent_temperature"])) °C, humidity \(s(c["relative_humidity_2m"])) %, wind \(s(c["wind_speed_10m"])) km/h\n"
            for (i, day) in d["time"].array.enumerated() { out += "\n\(day.string ?? ""): \(sky(d["weather_code"].array[i])), \(s(d["temperature_2m_min"].array[i])) to \(s(d["temperature_2m_max"].array[i])) °C, rain \(s(d["precipitation_sum"].array[i])) mm (\(s(d["precipitation_probability_max"].array[i])) %), wind up to \(s(d["wind_speed_10m_max"].array[i])) km/h, sun \(d["sunrise"].array[i].string?.suffix(5) ?? "")–\(d["sunset"].array[i].string?.suffix(5) ?? "")" }
            out += "\n\nToday by the hour: " + stride(from: 0, to: min(24, h["time"].array.count), by: 3).map { "\(h["time"].array[$0].string?.suffix(5) ?? "") \(s(h["temperature_2m"].array[$0]))° \(s(h["precipitation_probability"].array[$0]))%" }.joined(separator: ", ")
            return .init(text: out)
        },
    ]
}

// ---- notifications -----------------------------------------------------------------------------------------------------

func noticeTools() -> [Tool] {
    let center = UNUserNotificationCenter.current()
    return [
        Tool(name: "notify", kit: .notices, about: "Send the user a notification at a certain time: for \"tell me in 20 minutes\". For things to be ticked off, a reminder is better.", input: schema(["text": text("What it says"), "at": text("When, such as 2026-12-24T15:00"), "in_minutes": number("Or in how many minutes from now")], ["text"]),
             done: "Set a notification:", now: "Setting a notification:", one: "set a notification", many: "set # notifications", object: { $0["text"].string }) { j in
            let t = try need(j, "text")
            guard try await center.requestAuthorization(options: [.alert, .sound]) else { throw Failure("The user has not allowed notifications. They can change it: Settings of iOS, Apps, coding, Notifications.") }
            let at = try j["in_minutes"].number.map { Date.now.addingTimeInterval($0 * 60) } ?? Moment.read(try need(j, "at")).date
            guard at > .now else { throw Failure("This time has passed already.") }
            let c = UNMutableNotificationContent()
            (c.title, c.body, c.sound) = ("coding", t, .default)
            let id = String(UUID().uuidString.prefix(8))
            try await center.add(.init(identifier: id, content: c, trigger: UNTimeIntervalNotificationTrigger(timeInterval: max(1, at.timeIntervalSinceNow), repeats: false)))
            return .init(text: "It comes at \(Moment.write(at)). Its id: \(id)")
        },
        Tool(name: "notifications", kit: .notices, about: "The notifications that are still to come; with \"cancel\" one of them is taken back.", input: schema(["cancel": text("The id of one to take back")]), done: "Looked at the notifications", now: "Looking at the notifications", one: "looked at the notifications", many: "looked at the notifications # times") { j in
            if let id = j["cancel"].string, !id.isEmpty { center.removePendingNotificationRequests(withIdentifiers: [id]) }
            let all = await center.pendingNotificationRequests()
            return .init(text: all.isEmpty ? "None is set." : all.map { "[\($0.identifier)] \(($0.trigger as? UNTimeIntervalNotificationTrigger)?.nextTriggerDate().map { Moment.write($0) } ?? "?"): \($0.content.body)" }.joined(separator: "\n"))
        },
    ]
}
