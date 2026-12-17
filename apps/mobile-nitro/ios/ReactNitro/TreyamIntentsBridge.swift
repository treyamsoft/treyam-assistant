import AppIntents
import CoreSpotlight
import Foundation
import TreyamPlatform

/// Connects the shared intents to the JS runtime and keeps Siri and Spotlight in step with the catalog.
enum TreyamIntentsBridge {
  private static var refresh: Task<Void, Never>?

  static func install() {
    TreyamIntentDispatch.handler = { request in
      do {
        return try await TreyamAppEvents.shared.dispatchIntent(request)
      } catch is TreyamAppEvents.IntentTimeout {
        throw TreyamIntentError.timedOut
      }
    }
    NotificationCenter.default.addObserver(
      forName: TreyamAppEvents.intentCatalogDidChange,
      object: nil,
      queue: .main
    ) { _ in
      MainActor.assumeIsolated {
        // One refresh at a time, so an older catalog never re-indexes after a newer one.
        refresh = Task { [previous = refresh] in
          await previous?.value
          await catalogDidChange()
        }
      }
    }
  }

  private static func catalogDidChange() async {
    TreyamAppShortcuts.updateAppShortcutParameters()
    if #available(iOS 18.0, *) {
      let threads = TreyamIntentCatalog.load().threads.map(ThreadEntity.init)
      try? await CSSearchableIndex.default().deleteAppEntities(ofType: ThreadEntity.self)
      try? await CSSearchableIndex.default().indexAppEntities(threads)
    }
  }
}
