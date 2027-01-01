import SwiftUI

struct ProfileView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var choice: PlayerPicker.Choice
    @State private var isSaving = false
    @State private var error: String?
    @State private var isConfirmingDelete = false
    @State private var isDeleting = false
    @State private var deleteError: String?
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
                        HStack(spacing: 24) {
                            Link("Privacy policy", destination: URL(string: GameText.siteURL + "/privacy")!)
                            Link("Support", destination: URL(string: GameText.siteURL + "/support")!)
                        }
                        .font(.game(.body, weight: .bold))
                        .foregroundStyle(Theme.sky)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        if let deleteError { ErrorText(deleteError) }
                        Button(isDeleting ? "Deleting…" : "Delete my account", role: .destructive) { isConfirmingDelete = true }
                            .font(.game(.body, weight: .bold))
                            .foregroundStyle(Theme.coral)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .disabled(isDeleting || isSaving)
                    }
                    .padding(16)
                }
            }
            .navigationTitle("Your player")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.paper, for: .navigationBar)
            .alert("Delete your account?", isPresented: $isConfirmingDelete) {
                Button("Delete", role: .destructive, action: deleteAccount)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("Your player, scores, history and group memberships will be gone for good. Groups you own pass to another member.")
            }
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }

    private func deleteAccount() {
        isDeleting = true
        deleteError = nil
        Task {
            defer { isDeleting = false }
            do {
                try await session.deleteAccount()
                dismiss()
            } catch {
                deleteError = error.localizedDescription
            }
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
