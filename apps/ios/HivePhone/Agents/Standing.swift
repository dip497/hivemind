import Foundation

/// What Home says of an agent beyond the overview: whether it is asleep or pinned, and how many
/// shells or tasks it left running when its turn ended.
struct Standing: Equatable {
    var asleep = false
    var pinned = false
    var running: UInt64 = 0

    /// Asleep agents may be left out of Home; pinned ones stay.
    var hideable: Bool { asleep && !pinned }

    static func of(_ phone: Phone) -> [AgentRef: Standing] {
        let choices = HomeChoices(
            status: "all", activity: "all", groupBy: "none", sortBy: "canvas", folded: [], seen: [:], offsetMinutes: 0)
        return of(phone.home(query: "", machine: nil, choices: choices))
    }

    static func of(_ homes: [HomeShown]) -> [AgentRef: Standing] {
        var all: [AgentRef: Standing] = [:]
        func take(_ entries: [HomeEntry], pinned: Bool) {
            for case .tile(_, _, let tile) in entries {
                all[tile.at] = Standing(asleep: tile.asleep, pinned: pinned, running: tile.background ?? 0)
            }
        }
        for home in homes {
            take(home.tree, pinned: false)
            take(home.pinned, pinned: true)
        }
        return all
    }
}
