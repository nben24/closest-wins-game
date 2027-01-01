import SwiftUI

struct GroupsView: View {
    @State private var groups: [GroupSummary]?
    @State private var adjective = Names.groupAdjectives.randomElement()!
    @State private var noun = Names.groupNouns.randomElement()!
    @State private var code = ""
    @State private var isBusy = false
    @State private var error: String?
    @State private var path: [GroupSummary] = []
    @FocusState private var isTypingCode: Bool

    private var cleanCode: String { code.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) } }

    var body: some View {
        NavigationStack(path: $path) {
            Stage {
                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        Text("GROUPS").font(.display(36, relativeTo: .largeTitle))
                        if let error { ErrorText(error) }
                        if let groups {
                            if groups.isEmpty {
                                MessageCard(title: "No groups yet", message: "Groups are private. Only people with your invite code can join.")
                            } else {
                                list(groups)
                            }
                        } else if error == nil {
                            LoadingView()
                        }
                        createCard
                        joinCard
                    }
                    .padding(16)
                }
                .scrollDismissesKeyboard(.interactively)
                .refreshable { await load() }
            }
            .toolbar { ToolbarItem(placement: .principal) { Wordmark() } }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.paper, for: .navigationBar)
            .navigationDestination(for: GroupSummary.self) { GroupView(id: $0.id, label: $0.label) { path = [] } }
            // Runs again on the way back from a group, which may have changed.
            .task(id: path) { if path.isEmpty { await load() } }
        }
    }

    private func load() async {
        do {
            let response: GroupsResponse = try await API.shared.get("/api/groups")
            groups = response.groups
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func open(_ request: @escaping () async throws -> GroupResponse) {
        isTypingCode = false
        isBusy = true
        error = nil
        Task {
            defer { isBusy = false }
            do {
                path = [try await request().group]
                code = ""
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func list(_ groups: [GroupSummary]) -> some View {
        VStack(spacing: 0) {
            ForEach(groups) { group in
                NavigationLink(value: group) {
                    HStack {
                        Text(group.label).font(.game(.body, weight: .bold)).lineLimit(1)
                        if group.isOwner { OwnerTag() }
                        Spacer()
                        Text("\(group.memberCount)").foregroundStyle(Theme.inkSoft).accessibilityLabel("\(group.memberCount) players")
                        Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Theme.inkSoft)
                    }
                    .frame(minHeight: 54)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if group.id != groups.last?.id { Divider().overlay(Theme.line) }
            }
        }
        .card(padding: 16)
    }

    private var createCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("START A GROUP").font(.display(22))
            Text("The \(adjective) \(noun)").font(.display(24)).foregroundStyle(Theme.sun).lineLimit(1).minimumScaleFactor(0.6)
            HStack(spacing: 10) {
                WordMenu(title: "First word", selection: $adjective, words: Names.groupAdjectives)
                WordMenu(title: "Second word", selection: $noun, words: Names.groupNouns)
            }
            SurpriseButton {
                adjective = Names.groupAdjectives.randomElement()!
                noun = Names.groupNouns.randomElement()!
            }
            Button("Create group") {
                open { try await API.shared.post("/api/groups", ["adjective": adjective, "noun": noun]) }
            }
            .buttonStyle(ChunkyButtonStyle.primary)
            .disabled(isBusy)
        }
        .card(padding: 18)
    }

    private var joinCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("JOIN WITH A CODE").font(.display(22))
            TextField("Invite code", text: $code, prompt: Text("ABCD2345").foregroundStyle(Theme.inkSoft.opacity(0.5)))
                .font(.system(.title2, design: .monospaced, weight: .bold))
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .focused($isTypingCode)
                .submitLabel(.join)
                .onSubmit { if cleanCode.count == 8 { join() } }
                .padding(.horizontal, 14)
                .frame(minHeight: 52)
                .background(Theme.paper, in: RoundedRectangle(cornerRadius: 12))
                .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line, lineWidth: 2) }
            Button("Join group", action: join)
                .buttonStyle(ChunkyButtonStyle.secondary)
                .disabled(isBusy || cleanCode.count != 8)
        }
        .card(padding: 18)
    }

    private func join() {
        let code = cleanCode
        open { try await API.shared.post("/api/groups/join", ["code": code]) }
    }
}

private struct OwnerTag: View {
    var body: some View {
        Text("owner").font(.game(.caption, weight: .semibold)).foregroundStyle(Theme.inkSoft)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .overlay { Capsule().strokeBorder(Theme.line) }
            .fixedSize()
    }
}

struct GroupView: View {
    private enum Change {
        case leave, newCode
        case remove(GroupMember)
    }

    let id: String
    let label: String
    let onLeave: () -> Void

    @State private var group: GroupDetail?
    @State private var error: String?
    @State private var isWeekly = false
    @State private var pending: Change?

    var body: some View {
        Stage {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text(label).font(.display(32, relativeTo: .largeTitle))
                    if let error { ErrorText(error) }
                    if let group {
                        Picker("Standings", selection: $isWeekly) {
                            Text("Today").tag(false)
                            Text("This week").tag(true)
                        }
                        .pickerStyle(.segmented)
                        standings(group)
                        invite(group)
                        members(group)
                        Button("Leave group", role: .destructive) { pending = .leave }
                            .font(.game(.body, weight: .bold))
                            .foregroundStyle(Theme.coral)
                            .frame(maxWidth: .infinity, minHeight: 48)
                    } else if error == nil {
                        LoadingView()
                    }
                }
                .padding(16)
            }
            .refreshable { await load() }
        }
        .navigationTitle("Group")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.paper, for: .navigationBar)
        .task { await load() }
        .alert(question.title, isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), presenting: pending) { change in
            Button(question.action, role: .destructive) { apply(change) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(question.message)
        }
    }

    private var question: (title: String, message: String, action: String) {
        switch pending {
        case .leave: ("Leave \(label)?", "You can come back with the invite code.", "Leave")
        case .newCode: ("Make a new invite code?", "The old code and link will stop working.", "Make new code")
        case .remove(let member): ("Remove \(member.name)?", "They can rejoin if they have the invite code.", "Remove")
        case nil: ("", "", "")
        }
    }

    private func load() async {
        do {
            let response: GroupDetailResponse = try await API.shared.get("/api/groups/\(id)")
            group = response.group
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func apply(_ change: Change) {
        struct Done: Decodable {}
        Task {
            do {
                switch change {
                case .leave:
                    let _: Done = try await API.shared.delete("/api/groups/\(id)")
                    onLeave()
                    return
                case .newCode:
                    let _: Done = try await API.shared.post("/api/groups/\(id)/invite", [String: String]())
                case .remove(let member):
                    let _: Done = try await API.shared.delete("/api/groups/\(id)/members/\(member.playerId)")
                }
                await load()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func standings(_ group: GroupDetail) -> some View {
        let rows = isWeekly ? group.weekly : group.daily
        return VStack(alignment: .leading, spacing: 10) {
            Text(isWeekly ? "From Monday, \(GameDate.short(group.weekStart)). Each player's best 5 days count." : GameDate.long(group.date))
                .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
            if rows.isEmpty {
                Text(isWeekly ? "No finished games this week yet." : "Nobody has finished today's challenge yet.")
            }
            ForEach(rows) { RankRow(row: $0) }
            if !isWeekly, !group.notFinished.isEmpty {
                Text("Still to play: \(group.notFinished.map(\.name).joined(separator: ", "))")
                    .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
            }
        }
        .card(padding: 16)
    }

    private func invite(_ group: GroupDetail) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("INVITE PEOPLE").font(.display(22))
            Text("Anyone with this code can join. Only share it with people you know.")
                .font(.game(.callout)).foregroundStyle(Theme.inkSoft)
            Text(group.inviteCode)
                .font(.system(.title, design: .monospaced, weight: .bold)).kerning(4)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity).padding(.vertical, 12)
                .background(Theme.paper, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("invite-code")
            ShareLink(item: "Join \"\(group.label)\" on \(GameText.title). Five number questions a day, closest guess wins.\n\(GameText.siteURL)/join/\(group.inviteCode)") {
                Label("Share invite", systemImage: "square.and.arrow.up")
            }
            .buttonStyle(ChunkyButtonStyle.primary)
            if group.isOwner {
                Button("Make a new code") { pending = .newCode }
                    .font(.game(.body, weight: .bold)).foregroundStyle(Theme.inkSoft).frame(minHeight: 44)
            }
        }
        .card(padding: 18)
    }

    private func members(_ group: GroupDetail) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("PLAYERS").font(.display(22))
            ForEach(group.members) { member in
                HStack(spacing: 10) {
                    AvatarView(id: member.avatarId)
                    Text(member.name + (member.isViewer ? " (you)" : "")).lineLimit(1)
                    if member.role == "owner" { OwnerTag() }
                    Spacer()
                    if group.isOwner, !member.isViewer {
                        Button("Remove") { pending = .remove(member) }
                            .font(.game(.callout, weight: .bold)).foregroundStyle(Theme.coral).frame(minHeight: 44)
                            .accessibilityLabel("Remove \(member.name)")
                    }
                }
            }
        }
        .card(padding: 18)
    }
}
