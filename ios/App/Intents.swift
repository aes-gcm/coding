// For Siri, Spotlight, Shortcuts and the Action button.
import AppIntents

struct NewChatIntent: AppIntent {
    static let title: LocalizedStringResource = "New chat"
    static let description = IntentDescription("Opens an empty chat with your model.")
    static let supportedModes: IntentModes = .foreground
    @MainActor func perform() async throws -> some IntentResult {
        Phone.shared.want(.chat)
        return .result()
    }
}

struct NewSessionIntent: AppIntent {
    static let title: LocalizedStringResource = "New coding session"
    static let description = IntentDescription("Opens an empty coding session on your computer.")
    static let supportedModes: IntentModes = .foreground
    @Parameter(title: "Listen at once", default: false) var talk: Bool
    init() {}
    init(talk: Bool) { self.talk = talk }
    @MainActor func perform() async throws -> some IntentResult {
        Phone.shared.want(.session(talk: talk))
        return .result()
    }
}

struct Shortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: NewChatIntent(), phrases: ["New chat in \(.applicationName)", "Ask \(.applicationName)"], shortTitle: "New chat", systemImageName: "bubble.left")
        AppShortcut(intent: NewSessionIntent(), phrases: ["New session in \(.applicationName)"], shortTitle: "New session", systemImageName: "terminal")
        AppShortcut(intent: NewSessionIntent(talk: true), phrases: ["Talk to \(.applicationName)"], shortTitle: "Talk to coding", systemImageName: "mic")
    }
}
