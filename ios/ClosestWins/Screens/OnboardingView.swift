import SwiftUI

struct OnboardingView: View {
    @Environment(Session.self) private var session
    @State private var choice = PlayerPicker.Choice()
    @State private var isSaving = false
    @State private var error: String?

    var body: some View {
        Stage {
            ScrollView {
                VStack(spacing: 22) {
                    VStack(spacing: 8) {
                        LogoMark(size: 64)
                        Text(GameText.title.uppercased()).font(.display(46, relativeTo: .largeTitle)).kerning(1).foregroundStyle(Theme.sun)
                        Text(GameText.tagline).font(.game(.title3)).foregroundStyle(Theme.inkSoft)
                    }
                    .multilineTextAlignment(.center)

                    VStack(alignment: .leading, spacing: 12) {
                        rule("📖", "4 seconds to read each question.")
                        rule("⏱️", "10 seconds to guess a number.")
                        rule("🎯", "No need to be exact. Closer earns more, up to 1,000 points.")
                    }
                    .card()

                    picker
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 20)
            }
            .safeAreaInset(edge: .bottom) {
                VStack(spacing: 8) {
                    if let error { ErrorText(error) }
                    Button(isSaving ? "Saving…" : "Let's play", action: save)
                        .buttonStyle(ChunkyButtonStyle.primary)
                        .disabled(isSaving)
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .background(Theme.paper)
            }
        }
    }

    private func rule(_ icon: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(icon).accessibilityHidden(true)
            Text(text)
        }
    }

    private var picker: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("PICK YOUR PLAYER").font(.display(24))
            PlayerPicker(choice: $choice)
            Text("No email or password. Your history is saved on this device only.")
                .font(.game(.footnote))
                .foregroundStyle(Theme.inkSoft)
            Link("Privacy policy", destination: URL(string: GameText.siteURL + "/privacy")!)
                .font(.game(.footnote, weight: .bold))
                .foregroundStyle(Theme.sky)
                .frame(minHeight: 44)
        }
    }

    private func save() {
        isSaving = true
        error = nil
        Task {
            defer { isSaving = false }
            do {
                try await session.saveProfile(avatarId: choice.avatarId, adjective: choice.adjective, noun: choice.noun)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
