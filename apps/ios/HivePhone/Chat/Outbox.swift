import Foundation
import Observation

/// A message the person sent from this phone, kept until the agent's conversation has it: its words
/// and photos, and where it stands.
@MainActor
@Observable
final class Outgoing: Identifiable {
    enum Stage: Equatable {
        case going
        case sent
        /// The computer holds it until the agent's turn ends.
        case held
        case failed(String)
    }

    nonisolated let id = UUID()
    let agent: AgentRef
    let text: String
    let photos: [PickedPhoto]
    /// When the person sent it, ms since the epoch.
    let at: UInt64
    fileprivate(set) var stage: Stage = .going
    /// Which try this is: an answer to one before it says nothing of this one.
    @ObservationIgnored fileprivate var attempt = 0

    init(agent: AgentRef, text: String, photos: [PickedPhoto], at: UInt64) {
        self.agent = agent
        self.text = text
        self.photos = photos
        self.at = at
    }

    /// How far before it was sent the conversation may say it was said: the computer's clock and the
    /// phone's apart.
    private static let skew: UInt64 = 5 * 60_000

    /// Whether the conversation's entry `said` at `time` is this message. With photos, the
    /// conversation has their marks before the words, or their paths after them.
    func isEntry(said: String, at time: UInt64) -> Bool {
        guard time + Self.skew >= at else { return false }
        let words = said.replacing(/\[Image #\d+\]\s*/, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        if words == text { return true }
        guard !photos.isEmpty, words.hasPrefix(text) else { return false }
        return words.dropFirst(text.count).split(whereSeparator: \.isWhitespace).allSatisfy { $0.contains("/") || $0.contains("\\") }
    }
}

/// What the person sent and the agents' conversations do not have yet, whichever screen shows, so
/// that nothing is lost when it fails or the person looks away. One goes at a time to each agent, in
/// the order sent: a short message never overtakes a long one with photos.
@MainActor
@Observable
final class Outbox {
    typealias Send = @MainActor (AgentRef, String, [Photo]) async throws -> TakenMessage?

    private var items: [AgentRef: [Outgoing]] = [:]
    @ObservationIgnored private var busy: Set<AgentRef> = []
    /// The entries that were messages of this phone: told again, one is no later message with the
    /// same words.
    @ObservationIgnored private var arrivals: Set<String> = []
    @ObservationIgnored private let send: Send
    /// How long a message may take to go: words alone, and with photos.
    @ObservationIgnored private let patience: (words: Duration, photos: Duration)

    init(patience: (words: Duration, photos: Duration) = (.seconds(45), .seconds(180)), send: @escaping Send) {
        self.patience = patience
        self.send = send
    }

    /// The messages kept for `agent`, oldest first.
    func of(_ agent: AgentRef) -> [Outgoing] {
        items[agent] ?? []
    }

    @discardableResult
    func add(_ text: String, _ photos: [PickedPhoto], to agent: AgentRef, at: UInt64 = Outbox.now()) -> Outgoing {
        let item = Outgoing(agent: agent, text: text, photos: photos, at: at)
        items[agent, default: []].append(item)
        next(agent)
        return item
    }

    func tryAgain(_ item: Outgoing) {
        item.attempt += 1
        item.stage = .going
        next(item.agent)
    }

    /// The conversation has it, or it went back to the box.
    func forget(_ item: Outgoing) {
        items[item.agent]?.removeAll { $0 === item }
        if items[item.agent]?.isEmpty == true { items[item.agent] = nil }
    }

    /// The conversation of `agent` has the person's entry `id`: the first message it is shows as
    /// being sent no more.
    func arrived(_ id: String, said: String, at time: UInt64, from agent: AgentRef) {
        guard !arrivals.contains(id), let item = of(agent).first(where: { $0.isEntry(said: said, at: time) })
        else { return }
        arrivals.insert(id)
        forget(item)
    }

    /// The agent's screen was left: what went needs showing no more.
    func forgetSent(to agent: AgentRef) {
        for item in of(agent) where item.stage == .sent { forget(item) }
    }

    nonisolated static func now() -> UInt64 {
        UInt64(Date().timeIntervalSince1970 * 1000)
    }

    private func next(_ agent: AgentRef) {
        guard !busy.contains(agent) else { return }
        busy.insert(agent)
        Task {
            while let item = of(agent).first(where: { $0.stage == .going }) {
                await go(item)
            }
            busy.remove(agent)
        }
    }

    /// Sends `item`, until it is taken, refused, or took too long. An answer after that still
    /// counts, unless it was tried again since: a slow link may have carried it after all.
    private func go(_ item: Outgoing) async {
        let attempt = item.attempt
        let wait = item.photos.isEmpty ? patience.words : patience.photos
        await withCheckedContinuation { (settled: CheckedContinuation<Void, Never>) in
            let late = Task {
                do { try await Task.sleep(for: wait) } catch { return }
                item.stage = .failed("The connection stopped, so it may not have gone.")
                settled.resume()
            }
            Task {
                let stage: Outgoing.Stage
                do {
                    let taken = try await send(item.agent, item.text, item.photos.map(\.photo))
                    stage = taken.map { $0.held ? .held : .sent } ?? .failed("No agent runs there now.")
                } catch {
                    stage = .failed(ErrorText.of(error))
                }
                let inTime = item.stage == .going && item.attempt == attempt
                if inTime {
                    late.cancel()
                    item.stage = stage
                    settled.resume()
                } else if item.attempt == attempt, stage == .sent || stage == .held {
                    item.stage = stage
                }
            }
        }
    }
}
