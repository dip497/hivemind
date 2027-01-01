import SwiftUI

/// One agent (design §6.4, P7): what it and the person said, as a chat, newest at the bottom, with
/// what it waits on as its last row; a tool's row opens the use on its own screen. Its terminal opens
/// from an icon in the header over the whole screen, sized to the phone while Fit is on, with what
/// it waits on above it; back returns to the chat. An agent with no chat to read opens on its
/// terminal. A composer whose send stops the agent's turn while nothing is typed, and Type, which
/// types into its terminal as the person; its changes, and Close under More. The chat and the
/// terminal are both followed while the screen is up, so opening the terminal waits on nothing.
@MainActor
struct AgentScreen: View {
    enum Showing {
        case chat
        case terminal

        /// What the screen opens on: the chat when `agent` keeps a conversation its device can read
        /// (its manifest maps its session file), else its terminal.
        static func first(for agent: Agent?) -> Showing {
            agent?.hasConversation == true ? .chat : .terminal
        }
    }

    let model: PhoneModel
    let ref: AgentRef
    @State private var session: TerminalSession
    @State private var chat: ChatSession
    @State private var terminalOpen = false
    @State private var draft = Draft()
    @State private var awayForLong = false
    @Environment(\.accessibilityReduceTransparency) private var solid
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var composing: Composing? = nil
    @State private var showingDiff = false
    @State private var openedTool: ToolUse? = nil
    @Environment(\.dismiss) private var dismiss

    init(model: PhoneModel, ref: AgentRef) {
        self.model = model
        self.ref = ref
        _session = State(initialValue: TerminalSession(agent: ref))
        _chat = State(initialValue: ChatSession(agent: ref, outbox: model.outbox))
    }

    /// The agent as the newest overview has it; nil a moment after it was started, or once closed.
    private var agent: Agent? {
        model.overview.agents.first { $0.at == ref }
    }

    private var hasChat: Bool {
        Showing.first(for: agent) == .chat
    }

    /// The terminal is on screen: opened from the header, or the agent has no chat.
    private var terminalShown: Bool {
        terminalOpen || !hasChat
    }

    var body: some View {
        VStack(spacing: 0) {
            connection
            if terminalShown {
                if let agent, let waiting = agent.waiting {
                    waitCard(agent, waiting)
                }
                if let note {
                    Text(note)
                        .font(.footnote)
                        .foregroundStyle(Look.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(Look.raised)
                }
            }
            ZStack {
                if hasChat {
                    ChatScreen(session: chat, shown: !terminalShown, wait: chatWait, sendingActions: sendingActions) { use in
                        openedTool = use
                    }
                    .accessibilityHidden(terminalShown)
                }
                if terminalShown {
                    TerminalScreen(session: session)
                }
            }
            unsent
            working
            composer
        }
        .background { if seesThrough { ChatGround(look: model.look) } else { Look.background.ignoresSafeArea() } }
        .toolbarBackground(seesThrough ? .hidden : .automatic, for: .navigationBar)
        .navigationTitle(agent?.name ?? "Agent")
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden(terminalOpen)
        .toolbar {
            if terminalOpen {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        terminalOpen = false
                    } label: {
                        Image(systemName: "chevron.backward")
                            .fontWeight(.semibold)
                    }
                    .accessibilityLabel("Back to its chat")
                    .accessibilityIdentifier("terminal.close")
                }
            }
            ToolbarItem(placement: .principal) {
                title
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                if terminalShown {
                    fitButton
                }
                if !terminalOpen {
                    if hasChat {
                        Button {
                            terminalOpen = true
                        } label: {
                            Image(systemName: "terminal")
                        }
                        .accessibilityLabel("Its terminal")
                        .accessibilityIdentifier("agent.terminal.open")
                    }
                    Button {
                        showingDiff = true
                    } label: {
                        Image(systemName: "plus.forwardslash.minus")
                    }
                    .accessibilityLabel("What it changed")
                    Menu {
                        Button(role: .destructive) {
                            Task {
                                if await model.close(ref, named: agent?.name ?? "this agent") { dismiss() }
                            }
                        } label: {
                            Label("Close", systemImage: "xmark.circle")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                    }
                    .accessibilityLabel("More")
                }
            }
        }
        .navigationDestination(isPresented: $showingDiff) {
            DiffScreen(model: model, agent: ref)
        }
        .navigationDestination(item: $openedTool) { use in
            ToolScreen(use: use) { try await chat.unfold($0) }
        }
        .sheet(item: $composing) { item in
            AnswerSheet(model: model, agent: item.agent, waiting: item.waiting)
        }
        .onAppear {
            session.start(on: model.phone)
            chat.follow(on: model.phone)
        }
        .onDisappear {
            session.stop()
            // A tool opened over it is read whole through the chat, which goes on behind.
            guard openedTool == nil else { return }
            chat.stop()
            model.outbox.forgetSent(to: ref)
        }
    }

    /// Fit: on, the terminal is sized to the phone; off, it keeps the size it had.
    private var fitButton: some View {
        Button {
            session.toggleFitting()
        } label: {
            Text("Fit")
                .font(.subheadline.weight(.medium))
                .foregroundStyle(session.fitting ? Look.text : Look.secondary)
                .padding(.horizontal, 12)
                .frame(height: 30)
                .background(session.fitting ? Look.selected : Look.background, in: Capsule())
                .overlay { Capsule().strokeBorder(session.fitting ? Look.selected : Look.hairline, lineWidth: 1) }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Fit to the phone")
        .accessibilityAddTraits(session.fitting ? .isSelected : [])
        .accessibilityIdentifier("terminal.fit")
    }

    /// What the agent waits on, as the chat's last row.
    private var chatWait: ChatWait? {
        guard let agent, let waiting = agent.waiting else { return nil }
        return ChatWait(waiting: waiting, card: AnyView(waitCard(agent, waiting, inset: 0)))
    }

    private func waitCard(_ agent: Agent, _ waiting: Waiting, inset: CGFloat = 12) -> some View {
        WaitCard(model: model, agent: agent, waiting: waiting, inset: inset) {
            composing = Composing(agent: agent, waiting: waiting)
        } type: {
            typeIntoTerminal()
        }
    }

    /// Its name, and under it its state, workspace and machine.
    private var title: some View {
        VStack(spacing: 1) {
            Text(agent?.name ?? "Agent")
                .font(.headline)
                .tracking(-0.34)
                .foregroundStyle(Look.text)
                .lineLimit(1)
            if let agent {
                Text("\(AgentLook.word(agent.state)) · \(agent.workspaceName) · \(agent.machine)")
                    .font(.caption)
                    .foregroundStyle(Look.tertiary)
                    .lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }

    /// What stands between the person and the terminal, if anything.
    private var note: String? {
        let device = agent?.deviceName ?? "its device"
        switch session.end {
        case .exited(let code)?:
            return code == 0 ? "Its session ended." : "Its session ended (code \(code))."
        case .noSession?:
            return "There is no terminal to watch: its session ended before it was watched."
        case .refused(let why)?:
            return "\(device) said no: \(why)"
        case .notHeld?:
            return "Its workspace is not on \(device) now."
        case .unpaired?:
            return "\(device) is not one of your devices now."
        case nil:
            break
        }
        if let holder = session.holder {
            return "\(holder) holds its keyboard."
        }
        return nil
    }

    /// Type goes to the terminal: shown first, then the keyboard, once it is on screen.
    private func typeIntoTerminal() {
        if hasChat { terminalOpen = true }
        session.beginTyping()
    }

    private var composer: some View {
        Composer(
            name: agent?.name ?? "it", draft: $draft,
            canType: session.holder == nil && session.end == nil,
            canStop: agent.map(AgentLook.offersStop) ?? false,
            type: typeIntoTerminal,
            stop: interrupt,
            send: send,
            commands: { try await model.phone.commands(agent: ref) },
            problem: { model.notice = $0 })
    }

    /// Its device is not connected now: said once that lasts, not in the moment it takes to connect
    /// as the app opens.
    @ViewBuilder
    private var connection: some View {
        let device = model.overview.devices.first { $0.id == ref.device }
        let away = device.map { !$0.reachable } ?? false
        Group {
            if away && awayForLong, let device {
                Label("Reconnecting to \(device.name)…", systemImage: "wifi.slash")
                    .font(.footnote)
                    .foregroundStyle(Look.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                    .background(Look.raised)
                    .accessibilityIdentifier("agent.reconnecting")
            }
        }
        .task(id: away) {
            awayForLong = false
            guard away else { return }
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
            awayForLong = true
        }
    }

    /// For how long it has been at work, over the box while its chat shows.
    @ViewBuilder
    private var working: some View {
        if !terminalShown, let agent, case .working = agent.state, let since = agent.since {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text("Working · \(Ago.elapsed(since: since, now: context.date))")
                        .font(.footnote)
                        .monospacedDigit()
                        .foregroundStyle(Look.tertiary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.top, 6)
            }
        }
    }

    /// Over its terminal, which shows them not: its messages still on their way, or not sent.
    @ViewBuilder
    private var unsent: some View {
        if terminalShown {
            ForEach(model.outbox.of(ref).filter { $0.stage != .sent }) { item in
                SendingRow(item: item, actions: sendingActions)
                    .padding(.horizontal, 14)
                    .padding(.top, 6)
            }
        }
    }

    /// Its chat lets the computer's wallpaper through, as the computer's tools do.
    private var seesThrough: Bool {
        guard !terminalShown, !solid, contrast != .increased else { return false }
        if case .none = model.look.paper { return false }
        return model.look.look?.wallpaper.contentTint != nil
    }

    private var sendingActions: SendingActions {
        let sendNow: (() -> Void)? = agent?.canInterrupt == true ? { interrupt() } : nil
        return SendingActions(
            sendNow: sendNow,
            tryAgain: { model.outbox.tryAgain($0) },
            putBack: { item in
                if draft.putBack(item.text, item.photos) {
                    model.outbox.forget(item)
                } else {
                    model.notice = "A message takes at most \(PickedPhoto.most) photos: send or remove those in the box first."
                }
            })
    }

    private func interrupt() {
        model.act { _ = try await model.phone.interrupt(agent: ref) }
    }

    /// A message to the agent, as the person: in its chat at once, as it goes (`Outbox`).
    private func send() {
        guard !draft.isEmpty else { return }
        model.outbox.add(draft.words, draft.photos, to: ref)
        draft = Draft()
    }
}

/// What the agent waits on, as a card with the answers it allows: the chat's last row, or above the
/// terminal; what the phone cannot answer in a tap is answered in its terminal.
@MainActor
struct WaitCard: View {
    let model: PhoneModel
    let agent: Agent
    let waiting: Waiting
    /// The room either side of the card.
    var inset: CGFloat = 12
    let compose: () -> Void
    let type: () -> Void

    var body: some View {
        TimelineView(.everyMinute) { context in
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Dot(color: Look.waiting)
                    Text("\(NeedsSummary.asked(waiting.kind)) · \(Ago.span(since: waiting.since, now: context.date))")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Look.secondary)
                }
                WaitAsked(waiting: waiting)
                if Answers(waiting) == .terminal {
                    Button("Answer in its terminal", action: type)
                        .buttonStyle(.outlinedPill)
                } else {
                    AnswerButtons(model: model, agent: agent, waiting: waiting, compose: compose)
                }
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .raisedCard()
            .padding(.horizontal, inset)
            .padding(.vertical, inset == 0 ? 0 : 6)
        }
    }
}
