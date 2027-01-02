import Foundation
import Observation

/// Asking for what was said earlier, as the chat's first row shows it.
@MainActor
@Observable
final class EarlierMessages {
    enum Stage { case ready, loading, failed }
    fileprivate(set) var stage: Stage = .ready
}

/// One agent's conversation (design §5.4, P7): the `Conversation` followed, and the chat's log of
/// it; the files the agent sent; and what the person sent that the conversation does not have yet.
/// What the core tells goes into the log, and what that changed to the chat view, which draws
/// the rows. The core follows it across the background and the device's reconnects, from as far as
/// it told, so the app never follows it again on its own account.
@MainActor
final class ChatSession {
    let agent: AgentRef
    let outbox: Outbox
    private(set) var log = ChatLog()
    private(set) var files: [ReceivedFile] = []
    /// What the agent is writing, as the chat's last words, until the log has it.
    private(set) var writing: [ChatMarkdown.Piece] = []
    private var written: String? = nil
    /// The conversation was told at least once: until then the chat is loading.
    private(set) var loaded = false
    let earlier = EarlierMessages()
    weak var view: ChatView? {
        didSet { view?.reload() }
    }
    private var conversation: Conversation? = nil
    private var sentFiles: SentFiles? = nil
    /// Where what was said before the log's first row ends; nil when nothing was.
    private var earlierFrom: EarlierFrom? = nil
    /// Which conversation the listener's calls are about: one stopped may still be heard from.
    private var generation = 0
    /// How many times the log was told anew: a page asked for before is of another.
    private var anews = 0

    /// A chat that opens with fewer rows than this goes on back by itself.
    private static let few = 30

    init(agent: AgentRef, outbox: Outbox) {
        self.agent = agent
        self.outbox = outbox
    }

    var hasEarlier: Bool { earlierFrom != nil }

    /// Follows the conversation, unless it is followed already.
    func follow(on phone: Phone) {
        if conversation == nil { start(on: phone) }
    }

    /// Follows the conversation from the last of it the device sends. Its first telling is anew,
    /// so what the chat showed stays until it is replaced, with nothing blank between.
    func start(on phone: Phone) {
        stop()
        generation += 1
        let current = generation
        let relay = ConversationRelay { [weak self] told in
            guard let self, self.generation == current else { return }
            self.take(told)
        }
        conversation = phone.conversation(agent: agent, listener: relay)
        conversation?.tellWriting(listener: relay)
        sentFiles = phone.sentFiles(agent: agent, listener: SentFilesRelay { [weak self] files in
            guard let self, self.generation == current else { return }
            self.listed(files)
        })
    }

    func stop() {
        conversation?.stop()
        conversation = nil
        sentFiles?.stop()
        sentFiles = nil
    }

    private func take(_ told: [ConversationRelay.Told]) {
        for telling in told {
            switch telling {
            case .said(let entries, let anew):
                loaded = true
                let change = log.take(entries, anew: anew)
                if anew {
                    anews += 1
                    earlierFrom = conversation?.earlierFrom()
                    earlier.stage = .ready
                }
                arrived(log.rows[change.appended])
                readWriting()
                view?.apply(updated: change.updated.map { log.rows[$0].id })
                if anew, log.rows.count < Self.few { loadEarlier() }
            case .writing:
                if readWriting() { view?.apply(updated: []) }
            case .ended(let why):
                loaded = true
                if log.end(why) { view?.apply(updated: []) }
            }
        }
    }

    /// Reads what the agent is writing now: whether that changed.
    @discardableResult
    private func readWriting() -> Bool {
        let now = conversation?.writing()
        guard now != written else { return false }
        written = now
        writing = now.map(ChatMarkdown.pieces) ?? []
        return true
    }

    /// The person's messages among `rows` are shown as being sent no more.
    private func arrived(_ rows: ArraySlice<ChatRow>) {
        for row in rows {
            if case .person(let text) = row.said { outbox.arrived(row.id, said: text, at: row.at, from: agent) }
        }
    }

    func loadEarlier() {
        guard let conversation, let from = earlierFrom, earlier.stage != .loading else { return }
        earlier.stage = .loading
        let asked = anews
        Task {
            do {
                let page = try await conversation.earlier(from: from)
                guard asked == anews else { return }
                let change = log.prepend(page.entries)
                earlierFrom = page.from
                earlier.stage = .ready
                view?.apply(updated: change.updated.map { log.rows[$0].id }, above: true)
            } catch {
                if asked == anews { earlier.stage = .failed }
            }
        }
    }

    /// The tool use `id`, whole.
    func unfold(_ id: String) async throws -> UnfoldedTool? {
        try await conversation?.unfold(id: id)
    }

    /// The agent's whole list now: what came of a file still listed stays.
    private func listed(_ now: [SentFile]) {
        files = now.sorted { $0.at < $1.at }.map { file in
            files.first { $0.file.id == file.id } ?? ReceivedFile(file)
        }
        view?.apply(updated: [])
        for file in files.suffix(ReceivedFile.aheadCount) where file.file.size <= ReceivedFile.aheadBytes {
            fetch(file)
        }
    }

    func fetch(_ file: ReceivedFile) {
        if let sentFiles { file.fetch(from: sentFiles) }
    }
}
