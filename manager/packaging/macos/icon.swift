import AppKit

let output = URL(fileURLWithPath: CommandLine.arguments[1])
let sizes: [(Int, String)] = [(16,"icp4"),(32,"ic11"),(32,"icp5"),(64,"ic12"),
    (128,"ic07"),(256,"ic13"),(256,"ic08"),(512,"ic14"),(512,"ic09"),(1024,"ic10")]
var representations = Data()

func chunk(_ type: String, _ data: Data) -> Data {
    var result = Data(type.utf8)
    var length = UInt32(data.count + 8).bigEndian
    withUnsafeBytes(of: &length) { result.append(contentsOf: $0) }
    result.append(data)
    return result
}

for (pixels, name) in sizes {
    guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
          let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
        fatalError("Could not create an app icon bitmap")
    }
    let size = CGFloat(pixels)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    let tile = NSBezierPath(roundedRect: NSRect(x: size * 0.08, y: size * 0.08, width: size * 0.84, height: size * 0.84),
                            xRadius: size * 0.20, yRadius: size * 0.20)
    let first = NSColor(srgbRed: 0.38, green: 0.25, blue: 0.78, alpha: 1)
    let last = NSColor(srgbRed: 0.24, green: 0.18, blue: 0.53, alpha: 1)
    NSGradient(starting: first, ending: last)?.draw(in: tile, angle: 275)
    let configuration = NSImage.SymbolConfiguration(pointSize: size * 0.39, weight: .semibold)
        .applying(NSImage.SymbolConfiguration(paletteColors: [.white]))
    if let phone = NSImage(systemSymbolName: "phone.fill", accessibilityDescription: nil)?.withSymbolConfiguration(configuration) {
        let area = NSRect(x: (size - phone.size.width) / 2, y: (size - phone.size.height) / 2,
                          width: phone.size.width, height: phone.size.height)
        phone.draw(in: area)
    }
    context.flushGraphics()
    NSGraphicsContext.restoreGraphicsState()
    guard let png = bitmap.representation(using: .png, properties: [:]) else { fatalError("Could not encode the app icon") }
    representations.append(chunk(name, png))
}
try chunk("icns", representations).write(to: output)
