import SwiftUI

/// What may be done with a message the conversation does not have yet.
struct SendingActions {
    /// Stops the agent's turn, so that a held message goes now; nil when it cannot be stopped.
    let sendNow: (() -> Void)?
    let tryAgain: (Outgoing) -> Void
    let putBack: (Outgoing) -> Void
}

/// A message on its way: its photos, its words, and where it stands.
struct SendingRow: View {
    let item: Outgoing
    let actions: SendingActions

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            if !item.photos.isEmpty {
                HStack(spacing: 6) {
                    ForEach(item.photos) { photo in
                        Image(uiImage: photo.thumbnail)
                            .resizable()
                            .scaledToFill()
                            .frame(width: 64, height: 64)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(item.photos.count) photos")
            }
            if !item.text.isEmpty {
                Text(item.text)
                    .foregroundStyle(Look.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Look.selected, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            SendingStatus(item: item, actions: actions)
        }
        .padding(.leading, 48)
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}

/// Where a message stands, in words, and what may be done about it.
struct SendingStatus: View {
    let item: Outgoing
    let actions: SendingActions

    var body: some View {
        VStack(alignment: .trailing, spacing: 8) {
            HStack(spacing: 6) {
                if item.stage == .going { ProgressView().controlSize(.mini) }
                Text(words)
                    .font(.footnote)
                    .foregroundStyle(failed ? Look.failed : Look.tertiary)
                    .multilineTextAlignment(.trailing)
            }
            if failed {
                HStack(spacing: 8) {
                    Button("Put back") { actions.putBack(item) }
                        .buttonStyle(.choicePill(chosen: false))
                        .accessibilityIdentifier("sending.back")
                    Button("Try again") { actions.tryAgain(item) }
                        .buttonStyle(.choicePill(chosen: true))
                        .accessibilityIdentifier("sending.again")
                }
                .font(.footnote.weight(.medium))
            } else if item.stage == .held, let sendNow = actions.sendNow {
                Button("Send now", action: sendNow)
                    .buttonStyle(.choicePill(chosen: false))
                    .font(.footnote.weight(.medium))
            }
        }
    }

    private var failed: Bool {
        if case .failed = item.stage { return true }
        return false
    }

    private var words: String {
        switch item.stage {
        case .going: return "Sending…"
        case .sent: return "Sent"
        case .held: return "Queued · sends when it finishes"
        case .failed(let why): return "Not sent. \(why.prefix(1).uppercased())\(why.dropFirst())"
        }
    }
}

/// Above all that is shown: asks for what was said earlier.
struct EarlierRow: View {
    let earlier: EarlierMessages
    let load: () -> Void

    var body: some View {
        Button(action: load) {
            Text(words)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Look.secondary)
                .frame(maxWidth: .infinity, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(earlier.stage == .loading)
        .accessibilityIdentifier("chat.earlier")
    }

    private var words: String {
        switch earlier.stage {
        case .ready: return "Load earlier messages"
        case .loading: return "Loading…"
        case .failed: return "Couldn't load. Try again"
        }
    }
}

/// Tools used one after another, on one line that opens to them.
struct ToolsRow: View {
    let words: String
    let failed: Int
    let open: Bool

    var body: some View {
        HStack(spacing: 8) {
            Text(words)
                .font(.subheadline)
                .foregroundStyle(Look.secondary)
                .lineLimit(1)
            if failed > 0 {
                Text("\(failed) failed")
                    .font(.footnote)
                    .foregroundStyle(Look.failed)
            }
            Spacer(minLength: 4)
            Image(systemName: open ? "chevron.down" : "chevron.right")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(Look.tertiary)
        }
        .padding(.vertical, 4)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityValue(open ? "Open" : "Closed")
    }
}

/// A file the agent sent: its name, how much of it is here, and Download or Save.
struct FileRow: View {
    let file: ReceivedFile
    let fetch: () -> Void
    let save: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let picture = file.picture {
                Image(uiImage: picture)
                    .resizable()
                    .scaledToFit()
                    .frame(maxWidth: .infinity, maxHeight: 260, alignment: .leading)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .accessibilityLabel(file.file.name)
            }
            HStack(spacing: 10) {
                Image(systemName: "doc")
                    .foregroundStyle(Look.secondary)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.file.name)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(Look.text)
                        .lineLimit(2)
                        .truncationMode(.middle)
                    Text(words)
                        .font(.footnote)
                        .foregroundStyle(Look.tertiary)
                }
                Spacer(minLength: 8)
                action
            }
            if case .coming(let bytes) = file.stage, file.file.size > 0 {
                ProgressView(value: Double(min(bytes, file.file.size)), total: Double(file.file.size))
                    .tint(Look.text)
            }
        }
        .padding(12)
        .raisedCard()
    }

    @ViewBuilder
    private var action: some View {
        switch file.stage {
        case .waiting: button("Download", fetch)
        case .failed: button("Try again", fetch)
        case .here: button("Save", save)
        case .coming, .gone: EmptyView()
        }
    }

    private func button(_ name: String, _ act: @escaping () -> Void) -> some View {
        Button(name, action: act)
            .buttonStyle(.choicePill(chosen: false))
            .font(.footnote.weight(.medium))
            .accessibilityLabel("\(name) \(file.file.name)")
    }

    private var words: String {
        let size = ReceivedFile.size(file.file.size)
        switch file.stage {
        case .waiting, .here: return size
        case .coming(let bytes): return "\(ReceivedFile.size(bytes)) of \(size)"
        case .failed(let why): return why
        case .gone: return "No longer on the computer."
        }
    }
}
