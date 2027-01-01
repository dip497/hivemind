import Foundation
import Observation
import UIKit

/// A file an agent sent, in its chat: how much of it is here, then its bytes, until the chat is
/// left. It is only ever saved or shared; of its kinds, only pictures are drawn.
@MainActor
@Observable
final class ReceivedFile {
    enum Stage: Equatable {
        case waiting
        case coming(UInt64)
        case here(Data)
        case failed(String)
        /// The computer keeps it no more.
        case gone
    }

    let file: SentFile
    private(set) var stage: Stage = .waiting
    private(set) var picture: UIImage? = nil

    /// Files this small come without asking, the newest few.
    static let aheadBytes: UInt64 = 4 * 1024 * 1024
    static let aheadCount = 3
    private static let pictures: Set<String> = ["image/png", "image/jpeg", "image/webp", "image/gif"]

    init(_ file: SentFile) {
        self.file = file
    }

    func fetch(from files: SentFiles) {
        switch stage {
        case .coming, .here, .gone: return
        case .waiting, .failed: break
        }
        stage = .coming(0)
        let progress = ProgressRelay { [weak self] bytes in
            guard let self, case .coming = self.stage else { return }
            self.stage = .coming(bytes)
        }
        Task {
            do {
                let data = try await files.fetch(file: file, progress: progress)
                if Self.pictures.contains(file.mediaType), file.size <= Self.aheadBytes {
                    picture = UIImage(data: data)
                }
                stage = .here(data)
            } catch PhoneError.Refused {
                stage = .gone
            } catch {
                stage = .failed(ErrorText.of(error))
            }
        }
    }

    /// The file on disk under its own name, to hand to the share sheet.
    func written() throws -> URL? {
        guard case .here(let data) = stage else { return nil }
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("sent-files/\(file.id)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(file.name, isDirectory: false)
        try data.write(to: url, options: .atomic)
        return url
    }

    static func size(_ bytes: UInt64) -> String {
        Int64(clamping: bytes).formatted(.byteCount(style: .file))
    }
}

/// How much of a file came, hopped to the main thread.
private final class ProgressRelay: FileProgress, @unchecked Sendable {
    private let took: @MainActor (UInt64) -> Void

    init(took: @escaping @MainActor (UInt64) -> Void) {
        self.took = took
    }

    func came(bytes: UInt64) {
        let took = self.took
        DispatchQueue.main.async {
            MainActor.assumeIsolated { took(bytes) }
        }
    }
}

/// An agent's list of files, hopped to the main thread.
final class SentFilesRelay: SentFilesListener, @unchecked Sendable {
    private let took: @MainActor ([SentFile]) -> Void

    init(took: @escaping @MainActor ([SentFile]) -> Void) {
        self.took = took
    }

    func listed(files: [SentFile]) {
        let took = self.took
        DispatchQueue.main.async {
            MainActor.assumeIsolated { took(files) }
        }
    }
}
