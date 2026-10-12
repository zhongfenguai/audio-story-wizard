// 本机 macOS Vision 文字识别(离线、免费、支持中文)
// 编译: swiftc -O -o bin/ocr ocr.swift
// 用法: ./bin/ocr <langs,逗号分隔> <图片1> <图片2> ...
// 输出: JSON 数组 [{file, text, conf, boxes}]
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write("usage: ocr <langs> <image>...\n".data(using: .utf8)!)
    exit(2)
}
let langs = args[1].split(separator: ",").map(String.init)

let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = langs
req.usesLanguageCorrection = true

func ocr(_ path: String) -> [String: Any]? {
    guard let img = NSImage(contentsOfFile: path),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    do { try handler.perform([req]) } catch { return nil }
    let obs = req.results ?? []
    var parts: [String] = []
    var confs: [Float] = []
    var boxes: [[Double]] = []
    // 逐条保留:调用方需要按"是否含中文"过滤掉画面里的背景文字(衣服 logo、招牌等)
    var items: [[String: Any]] = []
    for o in obs {
        guard let c = o.topCandidates(1).first else { continue }
        parts.append(c.string)
        confs.append(c.confidence)
        let b = o.boundingBox
        let box: [Double] = [Double(b.minX), Double(b.minY), Double(b.width), Double(b.height)]
        boxes.append(box)
        items.append(["text": c.string, "conf": Double(c.confidence), "box": box])
    }
    let conf = confs.isEmpty ? 0 : Double(confs.reduce(0, +)) / Double(confs.count)
    return [
        "file": (path as NSString).lastPathComponent,
        "text": parts.joined(separator: " "),
        "conf": conf,
        "boxes": boxes,
        "obs": items,
    ]
}

var out: [[String: Any]] = []
for p in args.dropFirst(2) {
    if let r = ocr(p) { out.append(r) }
}
let data = try! JSONSerialization.data(withJSONObject: out, options: [])
FileHandle.standardOutput.write(data)
