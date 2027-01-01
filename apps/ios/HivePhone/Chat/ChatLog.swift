import Foundation

/// One row of the chat: what one entry said, or a tool the agent used with what it gave back.
struct ChatRow: Equatable {
    enum Said: Equatable {
        case person(String)
        case agent([ChatMarkdown.Piece])
        case tool(Tool, result: ToolResult?)
        /// What a tool gave back, of a use told before what the chat shows.
        case result(ToolResult)
    }

    /// The entry's id.
    let id: String
    /// When, ms since the epoch.
    let at: UInt64
    var said: Said

    /// A tool's use, or what one gave back, to open on its own screen.
    var tool: ToolUse? {
        switch said {
        case .tool(let tool, let result):
            return ToolUse(id: tool.id, name: tool.name, input: tool.about, result: result)
        case .result(let result):
            return ToolUse(id: result.of, name: "Output", input: nil, result: result)
        case .person, .agent:
            return nil
        }
    }
}

/// The chat of one conversation (design §5.4, P7): its rows in the order said, each entry's once,
/// by its id, a tool's result folded under its use. It only grows, but when it is told anew (the
/// first telling, and each after the agent began another session): then what it tells replaces
/// all. Each telling says what changed, so that the chat inserts the rows that are new and draws
/// again the few that changed, and lays out nothing else.
struct ChatLog {
    struct Change: Equatable {
        /// What was shown before is gone: the chat shows the log afresh.
        var reset = false
        /// The rows added at the end.
        var appended: Range<Int> = 0..<0
        /// The rows shown before that changed: a tool's result folded under its use.
        var updated: [Int] = []
    }

    private(set) var rows: [ChatRow] = []
    /// Why it is told no more, once it is.
    private(set) var ended: ConversationEnded? = nil
    private var shown: Set<String> = []
    /// Each tool use's row, by the use's id.
    private var uses: [String: Int] = [:]
    /// Each row's place, by its id.
    private var places: [String: Int] = [:]

    /// The row of the entry `id`.
    func row(_ id: String) -> ChatRow? {
        places[id].map { rows[$0] }
    }

    mutating func take(_ entries: [Entry], anew: Bool) -> Change {
        var change = Change()
        if anew {
            rows.removeAll()
            shown.removeAll()
            uses.removeAll()
            places.removeAll()
            ended = nil
            change.reset = true
        }
        let start = rows.count
        for entry in entries where shown.insert(entry.id).inserted {
            if case .toolOutput(let result) = entry.said, let row = uses[result.of], case .tool(let tool, nil) = rows[row].said {
                rows[row].said = .tool(tool, result: result)
                if row < start && !change.updated.contains(row) { change.updated.append(row) }
                continue
            }
            let said: ChatRow.Said
            switch entry.said {
            case .person(let text):
                said = .person(text)
            case .agent(let text):
                said = .agent(ChatMarkdown.pieces(text))
            case .toolUse(let tool):
                uses[tool.id] = rows.count
                said = .tool(tool, result: nil)
            case .toolOutput(let result):
                said = .result(result)
            }
            places[entry.id] = rows.count
            rows.append(ChatRow(id: entry.id, at: entry.at, said: said))
        }
        change.appended = start..<rows.count
        return change
    }

    /// Puts a page of what was said earlier above all of it; a result that stood alone goes under its
    /// use when the page has it. What it changed is by the rows' places after.
    mutating func prepend(_ entries: [Entry]) -> Change {
        var page = ChatLog()
        _ = page.take(entries.filter { !shown.contains($0.id) }, anew: true)
        var updated: [String] = []
        rows.removeAll { row in
            guard case .result(let result) = row.said, let use = page.uses[result.of],
                  case .tool(let tool, nil) = page.rows[use].said
            else { return false }
            page.rows[use].said = .tool(tool, result: result)
            updated.append(page.rows[use].id)
            return true
        }
        rows = page.rows + rows
        shown.formUnion(page.shown)
        uses = [:]
        places = [:]
        for (index, row) in rows.enumerated() {
            places[row.id] = index
            if case .tool(let tool, _) = row.said { uses[tool.id] = index }
        }
        return Change(updated: rows.indices.filter { updated.contains(rows[$0].id) })
    }

    /// Told once, last: whether this is the first time.
    mutating func end(_ why: ConversationEnded) -> Bool {
        guard ended == nil else { return false }
        ended = why
        return true
    }

    /// Why a conversation is told no more, in words.
    static func words(_ ended: ConversationEnded) -> String {
        switch ended {
        case .refused(let why):
            return "Not followed any more: \(why)"
        case .notHeld:
            return "Not followed any more: its workspace is not on its device now."
        case .unpaired:
            return "Not followed any more: its device is not one of yours now."
        }
    }
}
