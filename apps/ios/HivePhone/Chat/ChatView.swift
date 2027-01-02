import SwiftUI
import UIKit

/// The chat, for SwiftUI. It stays mounted while the terminal is shown, hidden, so that going back
/// finds it as it was.
struct ChatScreen: UIViewRepresentable {
    let session: ChatSession
    let shown: Bool
    /// What the agent waits on, as the chat's last row.
    let wait: ChatWait?
    /// What may be done with a message not in the conversation yet.
    let sendingActions: SendingActions
    /// A tool's row was tapped.
    let openTool: (ToolUse) -> Void

    func makeUIView(context: Context) -> ChatView {
        let view = ChatView()
        view.session = session
        session.view = view
        return view
    }

    func updateUIView(_ view: ChatView, context: Context) {
        view.isHidden = !shown
        view.openTool = openTool
        view.sendingActions = sendingActions
        // Read here, so that SwiftUI calls again when a message is added or goes.
        view.show(sending: session.outbox.of(session.agent), wait: wait)
    }

    static func dismantleUIView(_ view: ChatView, coordinator: ()) {
        if view.session?.view === view {
            view.session?.view = nil
        }
    }
}

/// What one place in the chat shows.
enum ChatItem {
    case earlier(EarlierMessages, load: () -> Void)
    case row(ChatRow)
    case tools(words: String, failed: Int, open: Bool)
    case file(ReceivedFile, fetch: () -> Void, save: () -> Void)
    case note(String)
    case sending(Outgoing, SendingActions)
    case wait(AnyView)
}

/// What the agent waits on, drawn as the chat's last row: drawn again when the wait changes.
struct ChatWait {
    let waiting: Waiting
    let card: AnyView
}

/// What an agent and the person said to each other (design §5.4, P7): a list laid out by
/// `ChatLayout` from the session's log. A table view keeps its
/// rows' heights one by one, so a telling inserts the places that are new and draws again the few
/// that changed, measures only the rows in sight, and lays out nothing else again. It is drawn from the
/// bottom up: rows fewer than a screenful sit at its bottom, and a view made shorter (the keyboard)
/// loses room at its top, so what the person reads stays. It follows the newest row until the person
/// scrolls up. SwiftUI draws each row (`ChatRowView`), and markdown's inline styles with it.
final class ChatView: UIView, UITableViewDelegate {
    /// Where the rows are read from.
    weak var session: ChatSession?
    /// A tool's row was tapped.
    var openTool: ((ToolUse) -> Void)?
    var sendingActions: SendingActions? {
        didSet {
            guard (sendingActions?.sendNow == nil) != (oldValue?.sendNow == nil) else { return }
            drawAgain(sending.map { .sending($0.id) })
        }
    }

    private static let reuse = "row"
    /// The room above the first row and under the last.
    private static let gap: CGFloat = 8
    private let list = ChatList(frame: .zero, style: .plain)
    private let newest: UIButton
    private let empty = UILabel()
    private var wait: ChatWait? = nil
    private var sending: [Outgoing] = []
    private var layout = ChatLayout()
    /// What the agent was writing, as last drawn.
    private var written: [ChatMarkdown.Piece] = []
    /// Rows of the folds of tools the person opened.
    private var opened: Set<String> = []
    private lazy var source = UITableViewDiffableDataSource<Int, ChatPlace>(tableView: list) { [weak self] table, path, place in
        self?.cell(table, path, place) ?? UITableViewCell()
    }
    private var applying = false
    private var following = true {
        didSet { newest.isHidden = following }
    }
    private var settling = false

    init() {
        var look = UIButton.Configuration.filled()
        look.image = UIImage(systemName: "arrow.down.to.line")
        look.cornerStyle = .capsule
        look.baseBackgroundColor = Tones.text
        look.baseForegroundColor = Tones.onPrimary
        newest = UIButton(configuration: look)
        super.init(frame: .zero)

        backgroundColor = .clear
        list.backgroundColor = .clear
        list.delegate = self
        list.separatorStyle = .none
        list.rowHeight = UITableView.automaticDimension
        list.estimatedRowHeight = 64
        list.contentInsetAdjustmentBehavior = .never
        list.contentInset = UIEdgeInsets(top: Self.gap, left: 0, bottom: Self.gap, right: 0)
        list.register(UITableViewCell.self, forCellReuseIdentifier: Self.reuse)
        list.contentSizeChanged = { [weak self] in self?.resized() }
        addSubview(list)
        source.defaultRowAnimation = .none

        empty.textColor = Tones.tertiary
        empty.font = .preferredFont(forTextStyle: .callout)
        empty.textAlignment = .center
        list.backgroundView = empty

        newest.accessibilityLabel = "Back to the newest"
        newest.isHidden = true
        newest.addAction(UIAction { [weak self] _ in self?.jumpToNewest() }, for: .primaryActionTriggered)
        addSubview(newest)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not used")
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let before = list.frame.size
        list.frame = bounds
        let size = newest.intrinsicContentSize
        newest.frame = CGRect(
            x: bounds.maxX - size.width - 16, y: bounds.maxY - size.height - 16,
            width: size.width, height: size.height)
        guard before != bounds.size else { return }
        settle()
        if following {
            scrollToNewest(animated: false)
        } else {
            // The bottom stays where it was on the screen: the room was taken from the top, or given there.
            let highest = -list.contentInset.top
            let lowest = max(highest, list.contentSize.height + list.contentInset.bottom - bounds.height)
            let y = list.contentOffset.y + before.height - bounds.height
            list.contentOffset.y = min(max(y, highest), lowest)
        }
    }

    /// A row grew or shrank by itself (a file came, a picture shows): what follows the newest stays there.
    private func resized() {
        settle()
        guard following, !applying, !settling else { return }
        settling = true
        list.contentOffset.y = max(-list.contentInset.top, list.contentSize.height + list.contentInset.bottom - list.bounds.height)
        settling = false
    }

    /// Rows fewer than a screenful sit at its bottom, the room above them.
    private func settle() {
        guard !settling else { return }
        settling = true
        defer { settling = false }
        let top = max(Self.gap, list.bounds.height - list.contentSize.height - Self.gap)
        guard abs(list.contentInset.top - top) > 0.5 else { return }
        list.contentInset.top = top
        if following || top > Self.gap {
            list.contentOffset.y = max(-top, list.contentSize.height + list.contentInset.bottom - list.bounds.height)
        }
    }

    // MARK: What is shown

    /// Shows the log afresh: when the chat is attached.
    func reload() {
        apply(updated: [])
    }

    /// One telling, as the log took it: `updated`, the rows shown before that changed. `above`: what
    /// came went in over what the person reads, which stays where it is.
    func apply(updated: [String], above: Bool = false) {
        guard let session else { return }
        let before = layout
        layout = ChatLayout(
            rows: session.log.rows, earlier: session.hasEarlier, files: session.files.map(\.file),
            writing: !session.writing.isEmpty, ended: session.log.ended != nil, sending: sending.map(\.id), waiting: wait != nil, opened: opened)
        var next = NSDiffableDataSourceSnapshot<Int, ChatPlace>()
        next.appendSections([0])
        next.appendItems(layout.places)
        let shown = Set(source.snapshot().itemIdentifiers)
        let changed = Set(updated)
        let writes = session.writing != written
        written = session.writing
        let again = layout.places.filter { place in
            guard shown.contains(place) else { return false }
            switch place {
            case .row(let id): return changed.contains(id)
            case .writing: return writes
            case .tools(let id):
                return layout.folds[id] != before.folds[id]
                    || layout.folds[id]?.contains { changed.contains(session.log.rows[$0].id) } == true
            default: return false
            }
        }
        next.reconfigureItems(again)
        let anchor = above && !following ? topmost() : nil
        applying = true
        source.apply(next, animatingDifferences: false)
        showEmpty()
        if following {
            scrollToNewest(animated: false)
        } else if let anchor {
            hold(anchor)
        }
        applying = false
    }

    /// What the person sent that the conversation does not have yet, and what the agent waits on.
    func show(sending: [Outgoing], wait: ChatWait?) {
        let waitChanged = self.wait?.waiting != wait?.waiting
        let old = self.sending.map(\.id)
        guard waitChanged || old != sending.map(\.id) else { return }
        let added = sending.contains { !old.contains($0.id) }
        let waited = self.wait != nil && wait != nil && waitChanged
        self.sending = sending
        self.wait = wait
        if added { following = true }
        apply(updated: [])
        if waited { drawAgain([.wait]) }
    }

    private func drawAgain(_ places: [ChatPlace]) {
        var now = source.snapshot()
        now.reconfigureItems(places.filter { now.indexOfItem($0) != nil })
        source.apply(now, animatingDifferences: false)
    }

    /// The first place in sight but the one that asks for more, and how far down the screen it is.
    private func topmost() -> (place: ChatPlace, y: CGFloat)? {
        for path in (list.indexPathsForVisibleRows ?? []).sorted() {
            guard let place = source.itemIdentifier(for: path), place != .earlier else { continue }
            return (place, list.rectForRow(at: path).minY - list.contentOffset.y)
        }
        return nil
    }

    /// Scrolls so that `anchor` is where it was. Twice: the rows come into sight take their own
    /// height once laid out.
    private func hold(_ anchor: (place: ChatPlace, y: CGFloat)) {
        for _ in 0..<2 {
            list.layoutIfNeeded()
            guard let path = source.indexPath(for: anchor.place) else { return }
            list.contentOffset.y = list.rectForRow(at: path).minY - anchor.y
        }
    }

    private func showEmpty() {
        empty.text = session?.loaded == true ? "Nothing said yet" : "Loading chat…"
        empty.isHidden = !layout.places.isEmpty
    }

    // MARK: The rows

    private func cell(_ table: UITableView, _ path: IndexPath, _ place: ChatPlace) -> UITableViewCell {
        let cell = table.dequeueReusableCell(withIdentifier: Self.reuse, for: path)
        let waits = place == .wait
        if let item = item(at: place) {
            cell.contentConfiguration = UIHostingConfiguration { ChatRowView(item: item) }
                .margins(.horizontal, waits ? 12 : 14)
                .margins(.vertical, waits ? 6 : 5)
        } else {
            cell.contentConfiguration = nil
        }
        cell.backgroundColor = .clear
        cell.selectionStyle = .none
        return cell
    }

    private func item(at place: ChatPlace) -> ChatItem? {
        guard let session else { return nil }
        switch place {
        case .earlier:
            return .earlier(session.earlier) { [weak session] in session?.loadEarlier() }
        case .row(let id):
            return session.log.row(id).map { .row($0) }
        case .tools(let id):
            guard let fold = layout.folds[id] else { return nil }
            let rows = fold.map { session.log.rows[$0] }
            let (words, failed) = ChatLayout.summary(rows)
            return .tools(words: words, failed: failed, open: rows.contains { opened.contains($0.id) })
        case .file(let id):
            guard let file = session.files.first(where: { $0.file.id == id }) else { return nil }
            return .file(file, fetch: { [weak session] in session?.fetch(file) }, save: { [weak self] in self?.save(file) })
        case .writing:
            return .row(ChatRow(id: "writing", at: 0, said: .agent(session.writing)))
        case .note:
            return session.log.ended.map { .note(ChatLog.words($0)) }
        case .sending(let id):
            guard let item = sending.first(where: { $0.id == id }), let sendingActions else { return nil }
            return .sending(item, sendingActions)
        case .wait:
            return wait.map { .wait($0.card) }
        }
    }

    /// A tool's row opens the use on its own screen; a fold opens to its rows.
    func tableView(_ tableView: UITableView, willSelectRowAt indexPath: IndexPath) -> IndexPath? {
        switch source.itemIdentifier(for: indexPath) {
        case .tools: return indexPath
        case .row(let id): return session?.log.row(id)?.tool == nil ? nil : indexPath
        default: return nil
        }
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: false)
        guard let session, let place = source.itemIdentifier(for: indexPath) else { return }
        switch place {
        case .row(let id):
            if let use = session.log.row(id)?.tool { openTool?(use) }
        case .tools(let id):
            let rows = (layout.folds[id] ?? []).map { session.log.rows[$0].id }
            if opened.isDisjoint(with: rows) { opened.insert(id) } else { opened.subtract(rows) }
            // What was tapped stays under the finger.
            following = false
            apply(updated: [id])
            list.layoutIfNeeded()
            following = atNewest
        default: break
        }
    }

    /// The system's share sheet, where Save to Files is.
    private func save(_ file: ReceivedFile) {
        guard let url = try? file.written(), var top = window?.rootViewController else { return }
        while let over = top.presentedViewController { top = over }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = self
        top.present(sheet, animated: true)
    }

    // MARK: Following the newest row

    private func scrollToNewest(animated: Bool) {
        let count = list.numberOfRows(inSection: 0)
        guard count > 0 else { return }
        let last = IndexPath(row: count - 1, section: 0)
        if animated {
            list.scrollToRow(at: last, at: .bottom, animated: true)
            return
        }
        list.scrollToRow(at: last, at: .bottom, animated: false)
        // The rows just come into sight take their own height once laid out; the end is then
        // where it really is.
        list.layoutIfNeeded()
        list.scrollToRow(at: last, at: .bottom, animated: false)
    }

    private func jumpToNewest() {
        following = true
        scrollToNewest(animated: true)
    }

    private var atNewest: Bool {
        list.contentOffset.y + list.bounds.height >= list.contentSize.height + list.adjustedContentInset.bottom - 48
    }

    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) {
        following = false
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if !decelerate { following = atNewest }
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) {
        following = atNewest
    }

    func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
        following = false
        return true
    }
}

/// The chat's table, saying when its content's size changed.
private final class ChatList: UITableView {
    var contentSizeChanged: (() -> Void)?

    override var contentSize: CGSize {
        didSet { if contentSize != oldValue { contentSizeChanged?() } }
    }
}
