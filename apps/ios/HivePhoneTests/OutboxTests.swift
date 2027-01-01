import XCTest
@testable import HivePhone

/// What the person sent and the conversation does not have yet (`Outbox`).
@MainActor
final class OutboxTests: XCTestCase {
    private let agent = AgentRef(device: "d1", workspace: "w1", tile: "t1")

    private func until(_ what: String, _ holds: () -> Bool) async {
        for _ in 0..<200 where !holds() { try? await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(holds(), what)
    }

    func testMessagesGoOneAtATimeInTheOrderSent() async {
        var sent: [String] = []
        var first: CheckedContinuation<Void, Never>?
        let outbox = Outbox { _, text, _ in
            sent.append(text)
            if text == "one" { await withCheckedContinuation { first = $0 } }
            return TakenMessage(held: text == "two")
        }
        let one = outbox.add("one", [], to: agent)
        let two = outbox.add("two", [], to: agent)
        await until("the first goes") { first != nil }
        XCTAssertEqual(sent, ["one"])
        first?.resume()
        await until("the second goes after it") { two.stage == .held }
        XCTAssertEqual(sent, ["one", "two"])
        XCTAssertEqual(one.stage, .sent)
    }

    func testAMessageThatFailsIsKeptAndGoesWhenTriedAgain() async {
        var reached = false
        let outbox = Outbox { _, _, _ in
            guard reached else { throw PhoneError.Unreachable(message: "desk did not answer") }
            return TakenMessage(held: false)
        }
        let item = outbox.add("fix the nav", [], to: agent)
        await until("it fails") { item.stage == .failed("desk did not answer") }
        XCTAssertEqual(outbox.of(agent).count, 1)
        reached = true
        outbox.tryAgain(item)
        await until("it goes") { item.stage == .sent }
    }

    func testAnAnswerThatComesAfterItWasGivenUpOnStillCountsButNotForALaterTry() async {
        var waiting: [CheckedContinuation<Void, Never>] = []
        let outbox = Outbox(patience: (.milliseconds(50), .milliseconds(50))) { _, _, _ in
            await withCheckedContinuation { waiting.append($0) }
            return TakenMessage(held: waiting.count == 2)
        }
        func failed(_ item: Outgoing) -> Bool {
            if case .failed = item.stage { return true }
            return false
        }
        let item = outbox.add("one", [], to: agent)
        await until("given up on") { failed(item) }
        outbox.tryAgain(item)
        await until("tried again") { waiting.count == 2 }
        // The first try's answer, now: it says nothing of the second.
        waiting[0].resume()
        await until("given up on again") { failed(item) }
        waiting[1].resume()
        await until("it went after all") { item.stage == .held }
    }

    func testTheConversationsEntryIsTheMessageByItsWordsAndItsTime() {
        let at: UInt64 = 1_790_000_000_000
        let plain = Outgoing(agent: agent, text: "fix it", photos: [], at: at)
        XCTAssertTrue(plain.isEntry(said: "fix it", at: at - 60_000))
        XCTAssertFalse(plain.isEntry(said: "fix it", at: at - 600_000), "said long before it was sent")
        XCTAssertFalse(plain.isEntry(said: "fix it /tmp/a.png", at: at))
        let photo = PickedPhoto(photo: Photo(kind: "image/png", bytes: Data()), thumbnail: UIImage())
        let pictured = Outgoing(agent: agent, text: "fix it", photos: [photo], at: at)
        XCTAssertTrue(pictured.isEntry(said: "[Image #1] fix it", at: at))
        XCTAssertTrue(pictured.isEntry(said: "fix it /tmp/a.png", at: at))
        XCTAssertFalse(pictured.isEntry(said: "fix it now", at: at))
    }

    func testAnEntryToldAgainIsNotALaterMessageWithTheSameWords() async {
        let outbox = Outbox { _, _, _ in throw PhoneError.Unreachable(message: "away") }
        let at = Outbox.now()
        outbox.add("yes", [], to: agent, at: at)
        outbox.arrived("e1", said: "yes", at: at, from: agent)
        XCTAssertTrue(outbox.of(agent).isEmpty)
        let again = outbox.add("yes", [], to: agent, at: at + 60_000)
        outbox.arrived("e1", said: "yes", at: at, from: agent)
        XCTAssertEqual(outbox.of(agent).map(\.id), [again.id])
        outbox.arrived("e2", said: "yes", at: at + 61_000, from: agent)
        XCTAssertTrue(outbox.of(agent).isEmpty)
    }

    func testPutBackGoesBeforeWhatWasWrittenSinceWithinThePhotosAMessageTakes() {
        let photo = PickedPhoto(photo: Photo(kind: "image/png", bytes: Data()), thumbnail: UIImage())
        var draft = Draft(text: "and the footer", photos: [photo, photo, photo])
        XCTAssertFalse(draft.putBack("fix the nav", [photo, photo]))
        XCTAssertEqual(draft.text, "and the footer")
        XCTAssertTrue(draft.putBack("fix the nav", [photo]))
        XCTAssertEqual(draft.text, "fix the nav and the footer")
    }

    func testCommandsThatStartAsTypedComeBeforeThoseThatHoldIt() {
        let all = ["clear", "compact", "recompact"].map { SlashCommand(name: $0, description: nil) }
        XCTAssertEqual(CommandSuggestions.found("COMP", in: all).map(\.name), ["compact", "recompact"])
        XCTAssertEqual(CommandSuggestions.typed(in: "/co"), "co")
        XCTAssertNil(CommandSuggestions.typed(in: "/compact now"))
        XCTAssertNil(CommandSuggestions.typed(in: "look in /etc"))
    }

    func testATapIsACellOfTheScreenAndNotOfTheScrollback() {
        var lines = TerminalLines()
        _ = lines.apply(anUpdate(revision: 1, cols: 80, rows: 24, first: 0, count: 100, []))
        XCTAssertNil(lines.cell(column: 3, offset: 75))
        XCTAssertEqual(lines.cell(column: 3, offset: 76).map { [$0.col, $0.row] }, [4, 1])
        XCTAssertEqual(lines.cell(column: 79, offset: 99).map { [$0.col, $0.row] }, [80, 24])
        XCTAssertNil(lines.cell(column: 80, offset: 99))
    }
}
