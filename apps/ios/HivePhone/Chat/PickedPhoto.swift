import ImageIO
import UIKit
import UniformTypeIdentifiers

/// A photo to give with a message, as the computer takes them: a png, jpeg, webp or gif kept as it
/// is when small, else drawn again as a jpeg at most 2048 pixels on its longer side.
struct PickedPhoto: Identifiable {
    let id = UUID()
    let photo: Photo
    let thumbnail: UIImage

    /// The most photos one message takes.
    static let most = 4
    private static let small = 1024 * 1024
    private static let side = 2048
    private static let kept: [UTType] = [.png, .jpeg, .webP, .gif]

    /// Nil when `data` is no picture the phone reads.
    static func of(_ data: Data) -> PickedPhoto? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let drawn = image(source, side: 240)
        else { return nil }
        let type = (CGImageSourceGetType(source) as String?).flatMap { UTType($0) }
        if let type, kept.contains(type), let mime = type.preferredMIMEType, data.count <= small {
            return PickedPhoto(photo: Photo(kind: mime, bytes: data), thumbnail: UIImage(cgImage: drawn))
        }
        guard let whole = image(source, side: side), let jpeg = UIImage(cgImage: whole).jpegData(compressionQuality: 0.85)
        else { return nil }
        return PickedPhoto(photo: Photo(kind: "image/jpeg", bytes: jpeg), thumbnail: UIImage(cgImage: drawn))
    }

    private static func image(_ source: CGImageSource, side: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary)
    }
}
