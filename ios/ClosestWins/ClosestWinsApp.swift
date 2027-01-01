import SwiftUI

@main
struct ClosestWinsApp: App {
    @State private var session = Session()

    init() {
        #if DEBUG
        // UI tests start as a brand-new player.
        if ProcessInfo.processInfo.arguments.contains("-reset-player") {
            HTTPCookieStorage.shared.removeCookies(since: .distantPast)
            TokenStore.removeAll()
            if let id = Bundle.main.bundleIdentifier { UserDefaults.standard.removePersistentDomain(forName: id) }
        }
        #endif
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(session)
                .preferredColorScheme(.dark)
                .tint(Theme.sun)
        }
    }
}

struct RootView: View {
    enum Tab: Hashable { case today, ranks, groups, history }

    @Environment(Session.self) private var session
    @State private var tab: Tab = .today

    var body: some View {
        Group {
            switch session.status {
            case .loading:
                Stage { LoadingView() }
            case .failed(let message):
                Stage {
                    MessageCard(title: "Can't load the game", message: message, action: "Try again") {
                        Task { await session.load() }
                    }
                    .padding()
                }
            case .ready where session.player == nil:
                OnboardingView()
            case .ready:
                TabView(selection: $tab) {
                    HomeView(showRanks: { tab = .ranks })
                        .tabItem { Label("Today", systemImage: "target") }
                        .tag(Tab.today)
                    LeaderboardView()
                        .tabItem { Label("Ranks", systemImage: "trophy.fill") }
                        .tag(Tab.ranks)
                    GroupsView()
                        .tabItem { Label("Groups", systemImage: "person.3.fill") }
                        .tag(Tab.groups)
                    HistoryView()
                        .tabItem { Label("History", systemImage: "calendar") }
                        .tag(Tab.history)
                }
            }
        }
        .task { await session.load() }
    }
}
