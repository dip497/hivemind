import PhotosUI
import SwiftUI

/// What the person is writing to an agent: words and photos.
struct Draft {
    var text = ""
    var photos: [PickedPhoto] = []

    var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var isEmpty: Bool { words.isEmpty && photos.isEmpty }

    /// Puts a message that did not go back, before what was written since: false when its photos
    /// would be more than one message takes.
    mutating func putBack(_ text: String, _ photos: [PickedPhoto]) -> Bool {
        guard self.photos.count + photos.count <= PickedPhoto.most else { return false }
        self.photos = photos + self.photos
        self.text = [text, words].filter { !$0.isEmpty }.joined(separator: " ")
        return true
    }
}

/// The slash commands that answer what is typed.
enum CommandSuggestions {
    /// What follows a `/` typed alone; nil when something else is typed.
    static func typed(in text: String) -> String? {
        guard text.hasPrefix("/"), !text.contains(where: \.isWhitespace) else { return nil }
        return String(text.dropFirst())
    }

    /// Those that start with `typed`, then those that hold it; eight at most.
    static func found(_ typed: String, in all: [SlashCommand]) -> [SlashCommand] {
        let typed = typed.lowercased()
        guard !typed.isEmpty else { return Array(all.prefix(8)) }
        let starts = all.filter { $0.name.lowercased().hasPrefix(typed) }
        let holds = all.filter { !$0.name.lowercased().hasPrefix(typed) && $0.name.lowercased().contains(typed) }
        return Array((starts + holds).prefix(8))
    }
}

/// A raised card pinned under the conversation: Type and photos on the left, the message, and a
/// round send on the right, which stops the agent's turn while nothing is typed and it can be
/// stopped. Over it, the agent's slash commands while `/` and a name are typed.
@MainActor
struct Composer: View {
    let name: String
    @Binding var draft: Draft
    let canType: Bool
    let canStop: Bool
    let type: () -> Void
    let stop: () -> Void
    let send: () -> Void
    /// The agent's commands, asked of the computer.
    let commands: () async throws -> [SlashCommand]
    let problem: (String) -> Void
    @State private var picking: [PhotosPickerItem] = []
    @State private var known: [SlashCommand]? = nil

    private var suggested: [SlashCommand] {
        guard let typed = CommandSuggestions.typed(in: draft.text), let known else { return [] }
        return CommandSuggestions.found(typed, in: known)
    }

    var body: some View {
        VStack(spacing: 8) {
            if !suggested.isEmpty { suggestions }
            VStack(alignment: .leading, spacing: 6) {
                if !draft.photos.isEmpty { photos }
                line
            }
            .padding(.leading, 6)
            .padding(.trailing, 8)
            .padding(.vertical, 6)
            .raisedCard(floating: true)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .task(id: CommandSuggestions.typed(in: draft.text) != nil) {
            // Asked once, the first time `/` is typed; again on the next when the computer did not say.
            guard known == nil, CommandSuggestions.typed(in: draft.text) != nil else { return }
            known = try? await commands()
        }
        .onChange(of: picking) { _, picked in
            guard !picked.isEmpty else { return }
            picking = []
            Task { await add(picked) }
        }
    }

    private var suggestions: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(suggested, id: \.name) { command in
                    Button {
                        draft.text = "/\(command.name) "
                    } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("/\(command.name)")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(Look.text)
                            if let description = command.description {
                                Text(description)
                                    .font(.footnote)
                                    .foregroundStyle(Look.tertiary)
                                    .lineLimit(1)
                            }
                        }
                        .padding(.horizontal, 14)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("command.\(command.name)")
                }
            }
            .padding(.vertical, 4)
        }
        .frame(maxHeight: 220)
        .fixedSize(horizontal: false, vertical: true)
        .raisedCard(floating: true)
    }

    private var photos: some View {
        HStack(spacing: 8) {
            ForEach(draft.photos) { photo in
                Button {
                    draft.photos.removeAll { $0.id == photo.id }
                } label: {
                    Image(uiImage: photo.thumbnail)
                        .resizable()
                        .scaledToFill()
                        .frame(width: 56, height: 56)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .overlay(alignment: .topTrailing) {
                            Image(systemName: "xmark.circle.fill")
                                .symbolRenderingMode(.palette)
                                .foregroundStyle(Look.onPrimary, Look.text)
                                .padding(3)
                        }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove photo")
            }
        }
        .padding(.leading, 6)
        .padding(.top, 4)
    }

    private var line: some View {
        HStack(spacing: 4) {
            Button(action: type) {
                Image(systemName: "keyboard")
                    .foregroundStyle(Look.secondary)
                    .frame(width: 36, height: 36)
            }
            .accessibilityLabel("Type into its terminal")
            .disabled(!canType)
            PhotosPicker(
                selection: $picking, maxSelectionCount: max(1, PickedPhoto.most - draft.photos.count), matching: .images
            ) {
                Image(systemName: "photo")
                    .foregroundStyle(Look.secondary)
                    .frame(width: 36, height: 36)
            }
            .accessibilityLabel("Add photos")
            .disabled(draft.photos.count >= PickedPhoto.most)
            TextField("Message \(name)", text: $draft.text)
                .textFieldStyle(.plain)
                .foregroundStyle(Look.text)
                .submitLabel(.send)
                .onSubmit(send)
                .padding(.leading, 4)
                .accessibilityIdentifier("agent.reply")
            if draft.isEmpty, canStop {
                round("stop.fill", size: 13, label: "Stop", action: stop)
            } else {
                round("arrow.up", size: 15, label: "Send", faint: draft.isEmpty, action: send)
                    .accessibilityIdentifier("agent.send")
                    .disabled(draft.isEmpty)
            }
        }
    }

    private func round(
        _ symbol: String, size: CGFloat, label: String, faint: Bool = false, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size, weight: .semibold))
                .foregroundStyle(Look.onPrimary)
                .frame(width: 34, height: 34)
                .background(Look.text.opacity(faint ? 0.25 : 1), in: Circle())
        }
        .accessibilityLabel(label)
    }

    private func add(_ picked: [PhotosPickerItem]) async {
        for item in picked {
            let data = try? await item.loadTransferable(type: Data.self)
            let photo = await Task.detached { data.flatMap(PickedPhoto.of) }.value
            guard let photo else {
                problem("That photo could not be read.")
                continue
            }
            if draft.photos.count < PickedPhoto.most { draft.photos.append(photo) }
        }
    }
}
