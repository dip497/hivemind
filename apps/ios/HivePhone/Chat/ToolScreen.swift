import SwiftUI

/// A tool the agent used, as its chat row opens it: its name, what it was given and what it gave
/// back.
struct ToolUse: Hashable {
    /// The use's id, to ask for it whole.
    let id: String
    let name: String
    let input: String?
    let result: ToolResult?

    /// What a row shows of a text: its first line.
    static func firstLine(of text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false).first.map { String($0) } ?? trimmed
    }
}

/// One use of a tool on its own screen: its input and its output whole, wrapped, selectable; the
/// output red when the use failed.
struct ToolScreen: View {
    let use: ToolUse
    /// The use whole, as the computer reads it: the chat is sent only the start of a long one.
    let unfold: (String) async throws -> UnfoldedTool?
    @State private var whole: UnfoldedTool? = nil
    @State private var problem: String? = nil

    private var input: String? { whole?.input ?? use.input }

    private var output: ToolResult? {
        guard let whole, let text = whole.output else { return use.result }
        return ToolResult(of: use.id, text: text, error: whole.failed)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let input, !input.isEmpty {
                    GroupLabel("Input")
                    ToolText(text: input, failed: false)
                        .padding(.bottom, 8)
                }
                GroupLabel("Output")
                if let result = output {
                    ToolText(text: result.text.isEmpty ? "Nothing" : result.text, failed: result.error)
                } else {
                    Text("Nothing yet: it has not finished.")
                        .font(.callout)
                        .foregroundStyle(Look.secondary)
                }
                if whole?.truncated == true {
                    footnote("Cut short: it is longer than the phone is sent.")
                }
                if let problem {
                    footnote("Only the start is shown: \(problem)")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(16)
        }
        .background(Look.background)
        .navigationTitle(whole?.name ?? use.name)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: use) {
            do {
                whole = try await unfold(use.id)
                problem = nil
            } catch {
                problem = ErrorText.of(error)
            }
        }
    }

    private func footnote(_ words: String) -> some View {
        Text(words)
            .font(.footnote)
            .foregroundStyle(Look.tertiary)
    }
}

/// A tool's input or output: monospace, wrapped, selectable.
private struct ToolText: View {
    let text: String
    let failed: Bool

    var body: some View {
        Text(text)
            .font(.footnote.monospaced())
            .foregroundStyle(failed ? Look.failed : Look.text)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .raisedCard()
    }
}
