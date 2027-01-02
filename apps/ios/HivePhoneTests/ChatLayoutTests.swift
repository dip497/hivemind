import XCTest
@testable import HivePhone

/// What the chat shows, in order (`ChatLayout`), and a page of earlier messages put above the log.
final class ChatLayoutTests: XCTestCase {
    private func rows(_ entries: [Entry]) -> [ChatRow] {
        var log = ChatLog()
        _ = log.take(entries, anew: true)
        return log.rows
    }

    private func layout(
        _ entries: [Entry], earlier: Bool = false, files: [SentFile] = [], writing: Bool = false, sending: [UUID] = [],
        waiting: Bool = false, opened: Set<String> = []
    ) -> ChatLayout {
        ChatLayout(
            rows: rows(entries), earlier: earlier, files: files, writing: writing, ended: false, sending: sending,
            waiting: waiting, opened: opened)
    }

    func testToolsUsedOneAfterAnotherFoldAndALoneOneDoesNot() {
        let entries = [
            agentUses("e1", tool: "u1"), personSays("e2"), agentUses("e3", tool: "u3"), agentUses("e4", tool: "u4"),
        ]
        XCTAssertEqual(layout(entries).places, [.row("e1"), .row("e2"), .tools("e3")])
        XCTAssertEqual(
            layout(entries, opened: ["e4"]).places, [.row("e1"), .row("e2"), .tools("e3"), .row("e3"), .row("e4")])
    }

    func testAFileFallsWhereItWasSentAndWhatIsWrittenSentAndAskedComesLast() {
        func said(_ id: String, _ at: UInt64) -> Entry { Entry(id: id, at: at, said: .person(text: id)) }
        func file(_ id: String, _ at: UInt64) -> SentFile {
            SentFile(id: id, name: "\(id).pdf", size: 1, mediaType: "application/pdf", at: at)
        }
        let sending = UUID()
        let shown = layout(
            [said("a", 10), said("b", 30)], earlier: true, files: [file("f", 20), file("g", 40)], writing: true,
            sending: [sending], waiting: true)
        XCTAssertEqual(
            shown.places, [.earlier, .row("a"), .file("f"), .row("b"), .file("g"), .writing, .sending(sending), .wait])
    }

    func testAFoldSaysHowManyOfEachAndHowManyFailed() {
        let shown = rows([
            Entry(id: "1", at: 1, said: .toolUse(tool: Tool(id: "a", name: "Bash", about: "make"))),
            agentUses("2", tool: "b"),
            Entry(id: "3", at: 1, said: .toolUse(tool: Tool(id: "c", name: "Bash", about: "ls"))),
            toolGives("4", of: "c", "no", error: true),
        ])
        let summary = ChatLayout.summary(shown)
        XCTAssertEqual(summary.words, "Run 2 · Edit 1")
        XCTAssertEqual(summary.failed, 1)
    }

    func testAnEarlierPageGoesAboveOnceAndTakesInAResultThatStoodAlone() {
        var log = ChatLog()
        _ = log.take([toolGives("e3", of: "u1"), personSays("e4")], anew: true)

        let change = log.prepend([personSays("e1"), agentUses("e2", tool: "u1"), personSays("e4")])

        XCTAssertEqual(log.rows.map(\.id), ["e1", "e2", "e4"])
        XCTAssertEqual(log.rows[1].tool?.result?.text, "done")
        XCTAssertEqual(change.updated, [1])
        // What comes after still finds its place.
        _ = log.take([agentUses("e5", tool: "u5")], anew: false)
        _ = log.take([toolGives("e6", of: "u5", "ok")], anew: false)
        XCTAssertEqual(log.row("e5")?.tool?.result?.text, "ok")
    }
}
