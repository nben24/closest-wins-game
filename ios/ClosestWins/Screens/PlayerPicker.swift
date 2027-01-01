import SwiftUI

/// Choose an avatar and a nickname from the approved lists.
struct PlayerPicker: View {
    struct Choice: Equatable {
        var avatarId = Names.avatars.randomElement()!.id
        var adjective = Names.adjectives.randomElement()!
        var noun = Names.nouns.randomElement()!
    }

    @Binding var choice: Choice

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 14) {
                AvatarView(id: choice.avatarId, size: 60)
                VStack(alignment: .leading, spacing: 2) {
                    Text("You'll appear as").smallLabel()
                    Text("\(choice.adjective) \(choice.noun)").font(.display(24)).lineLimit(1).minimumScaleFactor(0.6)
                    Text("A number is added if the name is taken.").font(.game(.caption)).foregroundStyle(Theme.inkSoft)
                }
            }
            .card(padding: 14)

            HStack(spacing: 10) {
                WordMenu(title: "First word", selection: $choice.adjective, words: Names.adjectives)
                WordMenu(title: "Second word", selection: $choice.noun, words: Names.nouns)
            }
            SurpriseButton {
                choice.adjective = Names.adjectives.randomElement()!
                choice.noun = Names.nouns.randomElement()!
            }

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 6), spacing: 8) {
                ForEach(Names.avatars) { avatar in
                    Button { choice.avatarId = avatar.id } label: {
                        RoundedRectangle(cornerRadius: 14)
                            .fill(Color(hex: avatar.background))
                            .aspectRatio(1, contentMode: .fit)
                            .overlay { Text(avatar.emoji).font(.title) }
                            .overlay {
                                if avatar.id == choice.avatarId { RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.sun, lineWidth: 4) }
                            }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(avatar.label)
                    .accessibilityAddTraits(avatar.id == choice.avatarId ? .isSelected : [])
                }
            }
        }
    }
}

struct WordMenu: View {
    let title: String
    @Binding var selection: String
    let words: [String]

    var body: some View {
        Menu {
            Picker(title, selection: $selection) {
                ForEach(words.sorted(), id: \.self) { Text($0) }
            }
        } label: {
            HStack {
                Text(selection).lineLimit(1).minimumScaleFactor(0.7)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.caption)
            }
            .font(.game(.body, weight: .bold))
            .foregroundStyle(.white)
            .padding(.horizontal, 14)
            .frame(minHeight: 50)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 2) }
        }
        .accessibilityLabel("\(title): \(selection)")
    }
}

struct SurpriseButton: View {
    let action: () -> Void

    var body: some View {
        Button("🎲 Surprise me", action: action)
            .font(.game(.body, weight: .bold))
            .foregroundStyle(Theme.inkSoft)
            .frame(minHeight: 44)
    }
}
