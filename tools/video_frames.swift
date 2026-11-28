// Writes frames of a video as PNG files (macOS, AVFoundation). Used by tools/video.py.
// usage: video_frames <video> <outdir> <fps> <start s> <duration s, 0 = to the end>
import AVFoundation
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
let fps = Double(a[3])!, start = Double(a[4])!, wanted = Double(a[5])!
let done = DispatchSemaphore(value: 0)
Task {
    do {
        let total = try await asset.load(.duration).seconds
        let length = wanted > 0 ? min(wanted, total - start) : total - start
        let gen = AVAssetImageGenerator(asset: asset)
        gen.appliesPreferredTrackTransform = true
        gen.maximumSize = CGSize(width: 640, height: 640)
        gen.requestedTimeToleranceBefore = .zero
        gen.requestedTimeToleranceAfter = CMTime(seconds: 0.5 / fps, preferredTimescale: 600)
        for i in 0..<max(0, Int(length * fps)) {
            let time = CMTime(seconds: start + Double(i) / fps, preferredTimescale: 600)
            let image = try await gen.image(at: time).image
            let url = URL(fileURLWithPath: a[2]).appendingPathComponent(String(format: "f%06d.png", i))
            let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(dest, image, nil)
            CGImageDestinationFinalize(dest)
        }
    } catch {
        FileHandle.standardError.write("error: \(error)\n".data(using: .utf8)!)
        exit(1)
    }
    done.signal()
}
done.wait()
