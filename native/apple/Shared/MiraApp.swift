import SwiftUI

@main
struct MiraApp: App {
    var body: some Scene {
        WindowGroup {
            GameWindow()
        }
        #if os(macOS)
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1280, height: 800)
        #elseif os(visionOS)
        .defaultSize(width: 1440, height: 900)
        #endif
    }
}

private struct GameWindow: View {
    static let background = Color(red: 5 / 255, green: 7 / 255, blue: 12 / 255)
    @State private var failed = false
    @State private var attempt = 0
    @State private var link: URL?
    @Environment(\.scenePhase) private var scenePhase
    #if os(macOS)
    @State private var activity: NSObjectProtocol?
    #endif

    var body: some View {
        ZStack {
            Self.background
            MiraWebView(active: scenePhase == .active, link: link) { failed = true }.id(attempt)
            if failed {
                Self.background
                VStack(spacing: 16) {
                    Text("Couldn’t load " + MiraConfig.displayName)
                        .font(.title2.weight(.semibold))
                    Text("Check your connection and try again.")
                        .foregroundStyle(.secondary)
                    Button("Retry") {
                        failed = false
                        attempt += 1
                    }
                    .buttonStyle(.borderedProminent)
                }
                .padding(32)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22))
                .padding()
            }
        }
        .ignoresSafeArea()
        .preferredColorScheme(.dark)
        // An invitation: the app's own scheme, or a mira.cc link the site vouches for.
        .onOpenURL { url in
            guard let page = MiraConfig.page(for: url) else { return }
            link = page
            failed = false
        }
        #if os(macOS)
        .onAppear { setPlaying(scenePhase == .active && !failed) }
        .onChange(of: scenePhase) { _, phase in setPlaying(phase == .active && !failed) }
        .onChange(of: failed) { _, value in setPlaying(scenePhase == .active && !value) }
        .onDisappear { setPlaying(false) }
        #elseif os(iOS)
        .statusBarHidden()
        // The world runs to every edge. Hide the home indicator, and make the system ask for a
        // second swipe before Control Centre or the app switcher takes a thumb off the controls.
        .persistentSystemOverlays(.hidden)
        .defersSystemGestures(on: .all)
        .onAppear { setAwake(scenePhase == .active && !failed) }
        .onChange(of: scenePhase) { _, phase in setAwake(phase == .active && !failed) }
        .onChange(of: failed) { _, value in setAwake(scenePhase == .active && !value) }
        .onDisappear { setAwake(false) }
        #endif
    }

    #if os(iOS)
    /// A drive with a controller or tilt gives the screen no touches; it must not dim and lock.
    private func setAwake(_ awake: Bool) { UIApplication.shared.isIdleTimerDisabled = awake }
    #endif

    #if os(macOS)
    private func setPlaying(_ playing: Bool) {
        if playing, activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(
                options: [.userInitiated, .idleDisplaySleepDisabled], reason: "Playing Mira")
        } else if !playing, let activity {
            ProcessInfo.processInfo.endActivity(activity)
            self.activity = nil
        }
    }
    #endif
}
