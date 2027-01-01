import SwiftUI

private struct AppLanguage: Identifiable {
    let id: String
    let name: String
    let prompt: String
    let action: String

    static let all = [
        AppLanguage(id: "en", name: "English", prompt: "", action: ""),
        AppLanguage(id: "fr", name: "Français", prompt: "Utiliser Carbon en français ?", action: "Passer au français"),
        AppLanguage(id: "es", name: "Español", prompt: "¿Usar Carbon en español?", action: "Cambiar a español"),
        AppLanguage(id: "it", name: "Italiano", prompt: "Vuoi usare Carbon in italiano?", action: "Passa all’italiano"),
        AppLanguage(id: "de", name: "Deutsch", prompt: "Carbon auf Deutsch verwenden?", action: "Auf Deutsch wechseln"),
        AppLanguage(id: "pt-PT", name: "Português (Portugal)", prompt: "Quer usar o Carbon em português?", action: "Mudar para português"),
        AppLanguage(id: "zh-Hans", name: "简体中文", prompt: "使用简体中文显示 Carbon？", action: "切换到简体中文"),
        AppLanguage(id: "ja", name: "日本語", prompt: "Carbon を日本語で使いますか？", action: "日本語に切り替える")
    ]

    static var suggested: AppLanguage? {
        guard let tag = Locale.preferredLanguages.first else { return nil }
        let language = Locale.Language(identifier: tag)
        guard let code = language.languageCode?.identifier, code != "en" else { return nil }
        if code == "zh" && language.script?.identifier != "Hans" { return nil }
        return all.first { $0.id.split(separator: "-").first == Substring(code) }
    }
}

@Observable private final class Messages {
    static let shared = Messages()
    private(set) var catalog: [String: String] = [:]

    init() {
        load(UserDefaults.standard.string(forKey: "carbon.language") ?? "en")
    }

    func load(_ language: String) {
        guard language != "en", let url = Bundle.main.url(forResource: "Messages-" + language, withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let messages = try? JSONDecoder().decode([String: String].self, from: data) else {
            catalog = [:]
            return
        }
        catalog = messages
    }
}

func localized(_ key: String, _ arguments: Any...) -> String {
    let text = Messages.shared.catalog[key] ?? key
    guard !arguments.isEmpty else { return text }
    return text.replacing(#/\{\{([0-9]+)\}\}/#) { match in
        guard let index = Int(match.1), arguments.indices.contains(index) else { return String(match.0) }
        return String(describing: arguments[index])
    }
}

struct LanguagePicker: View {
    @AppStorage("carbon.language") private var language = ""
    var onboarding = false

    var body: some View {
        Picker(localized("Language"), selection: Binding(
            get: { language.isEmpty ? "en" : language },
            set: { language = $0; Messages.shared.load($0) }
        )) {
            ForEach(AppLanguage.all) { choice in
                Text(verbatim: choice.name).tag(choice.id)
            }
        }
        if onboarding && language.isEmpty, let suggestion = AppLanguage.suggested {
            Button(suggestion.action) {
                language = suggestion.id
                Messages.shared.load(language)
            }
        }
    }
}

struct LanguageSuggestion: ViewModifier {
    @AppStorage("carbon.language") private var language = ""
    let returning: Bool

    func body(content: Content) -> some View {
        if let suggestion = AppLanguage.suggested {
            content.alert(suggestion.prompt, isPresented: Binding(
                get: { returning && language.isEmpty },
                set: { if !$0 && language.isEmpty { language = "en" } }
            )) {
                Button("Keep English", role: .cancel) { language = "en" }
                Button(suggestion.action) {
                    language = suggestion.id
                    Messages.shared.load(language)
                }
            } message: {
                Text("Switch Carbon to \(suggestion.name)? You can change the language in Settings.")
            }
        } else {
            content
        }
    }
}
