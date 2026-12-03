import Foundation
import MediaPlayer

/// Lock Screen / Control Center "Now Playing" media controls for the room
/// ShowModel is connected to (issue #399). A live room has no pause, so the
/// play/pause pair maps to mute/unmute instead: the mic while on stage, local
/// playback otherwise (ShowModel.toggleNowPlaying). One room at a time, like
/// LiveActivityController.
@MainActor
final class NowPlayingController {
    static let shared = NowPlayingController()

    struct Info {
        let title: String
        let speakerName: String
        let muted: Bool
    }

    private var onToggle: (() -> Void)?

    private init() {
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.addTarget { [weak self] _ in self?.handleCommand() ?? .commandFailed }
        center.pauseCommand.addTarget { [weak self] _ in self?.handleCommand() ?? .commandFailed }
        center.togglePlayPauseCommand.addTarget { [weak self] _ in self?.handleCommand() ?? .commandFailed }
    }

    /// Command Center calls targets on a queue of its own choosing, not
    /// necessarily the main thread, so this stays nonisolated and hops to
    /// the actor itself rather than touching `onToggle` directly.
    nonisolated private func handleCommand() -> MPRemoteCommandHandlerStatus {
        Task { @MainActor in self.onToggle?() }
        return .success
    }

    func start(info: Info, onToggle: @escaping () -> Void) {
        self.onToggle = onToggle
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = true
        center.pauseCommand.isEnabled = true
        center.togglePlayPauseCommand.isEnabled = true
        apply(info)
    }

    func update(_ info: Info) {
        guard onToggle != nil else { return }
        apply(info)
    }

    func end() {
        guard onToggle != nil else { return }
        onToggle = nil
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
        let center = MPRemoteCommandCenter.shared()
        center.playCommand.isEnabled = false
        center.pauseCommand.isEnabled = false
        center.togglePlayPauseCommand.isEnabled = false
    }

    private func apply(_ info: Info) {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: info.title,
            MPMediaItemPropertyArtist: info.speakerName,
            MPNowPlayingInfoPropertyIsLiveStream: true,
            MPNowPlayingInfoPropertyPlaybackRate: info.muted ? 0.0 : 1.0,
        ]
    }
}
