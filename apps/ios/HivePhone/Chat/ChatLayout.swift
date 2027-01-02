import Foundation

/// One place in the chat, named so that the list moves only what changed.
enum ChatPlace: Hashable {
    /// Asks for what was said earlier.
    case earlier
    /// An entry, by its id.
    case row(String)
    /// Tools used one after another, folded into one line, by the first one's id.
    case tools(String)
    /// A file the agent sent, by its id.
    case file(String)
    /// What the agent is writing.
    case writing
    /// Why the chat is told no more.
    case note
    /// A message the conversation does not have yet.
    case sending(UUID)
    /// What the agent waits on.
    case wait
}

/// What the chat shows, in order: what was said, each run of two or more tools folded into one line
/// until opened, each file where it falls among what was said, then what the agent is writing, what is
/// being sent and what the agent waits on.
struct ChatLayout: Equatable {
    private(set) var places: [ChatPlace] = []
    /// The rows of each fold, by its first one's id.
    private(set) var folds: [String: [Int]] = [:]

    init() {}

    init(
        rows: [ChatRow], earlier: Bool, files: [SentFile], writing: Bool = false, ended: Bool, sending: [UUID], waiting: Bool,
        opened: Set<String>
    ) {
        if earlier { places.append(.earlier) }
        var run: [Int] = []
        func closeRun() {
            guard let first = run.first else { return }
            let shown = run.map { ChatPlace.row(rows[$0].id) }
            if run.count == 1 {
                places += shown
            } else {
                let id = rows[first].id
                folds[id] = run
                places.append(.tools(id))
                if run.contains(where: { opened.contains(rows[$0].id) }) { places += shown }
            }
            run = []
        }
        var left = files[...]
        for (index, row) in rows.enumerated() {
            while let file = left.first, file.at < row.at {
                closeRun()
                places.append(.file(file.id))
                left.removeFirst()
            }
            if row.tool != nil {
                run.append(index)
            } else {
                closeRun()
                places.append(.row(row.id))
            }
        }
        closeRun()
        places += left.map { .file($0.id) }
        if writing { places.append(.writing) }
        if ended { places.append(.note) }
        places += sending.map { .sending($0) }
        if waiting { places.append(.wait) }
    }

    /// "Run 3 · Edit 2", and how many failed.
    static func summary(_ rows: [ChatRow]) -> (words: String, failed: Int) {
        var order: [String] = []
        var counts: [String: Int] = [:]
        var failed = 0
        for row in rows {
            guard let tool = row.tool else { continue }
            let name = verb(tool.name)
            if counts[name] == nil { order.append(name) }
            counts[name, default: 0] += 1
            if tool.result?.error == true { failed += 1 }
        }
        return (order.map { "\($0) \(counts[$0] ?? 0)" }.joined(separator: " · "), failed)
    }

    /// What a tool's row calls it: a command is run.
    static func verb(_ name: String) -> String {
        ["Bash", "shell", "exec_command", "local_shell"].contains(name) ? "Run" : name
    }
}
