import SwiftUI

struct ProfileView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var choice: PlayerPicker.Choice
    @State private var isSaving = false
    @State private var error: String?
    private let original: PlayerPicker.Choice

    init(player: Player) {
        original = .init(avatarId: player.avatarId, adjective: player.adjective, noun: player.noun)
        _choice = State(initialValue: original)
    }

    var body: some View {
        NavigationStack {
            Stage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        PlayerPicker(choice: $choice)
                        if let error { ErrorText(error) }
                        Button(isSaving ? "Saving…" : "Save changes", action: save)
                            .buttonStyle(ChunkyButtonStyle.primary)
                            .disabled(isSaving || choice == original)
                        VStack(alignment: .leading, spacing: 8) {
                            Text("ABOUT YOUR GUEST ACCOUNT").font(.display(18))
                            Text("You play as a guest: no email, no password. Your scores and groups are tied to this device, so a new phone starts you fresh as a new player.")
                                .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
                        }
                        .card(padding: 16)
                    }
                    .padding(16)
                }
            }
            .navigationTitle("Your player")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.paper, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }

    private func save() {
        isSaving = true
        error = nil
        Task {
            defer { isSaving = false }
            do {
                try await session.saveProfile(avatarId: choice.avatarId, adjective: choice.adjective, noun: choice.noun)
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
