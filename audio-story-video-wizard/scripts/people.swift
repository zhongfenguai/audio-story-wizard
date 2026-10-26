// 本机 macOS Vision 人物检测(离线、免费)—— 池级 PEOPLE.json 标注的生成端。
// 对标口径:对标账号A 62s 新片过半帧位有人物(85%+ 背影侧影),C6b 门槛 = 每集人物素材 ≥3 张。
// 编译: swiftc -O -o bin/people people.swift
// 用法: ./bin/people <图片1> <图片2> ...   → stdout JSON { "<文件名>": 人物数, ... }
// 姿态纪律(严禁正脸特写)不在这里判 —— Vision 只数人不出姿态,正脸过滤在入池与人审两道关。
import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 2 else {
    FileHandle.standardError.write("usage: people <image>...\n".data(using: .utf8)!)
    exit(2)
}

func detect(_ path: String) -> [String: Any]? {
    guard let img = NSImage(contentsOfFile: path),
          let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return nil }
    let handler = VNImageRequestHandler(cgImage: cg, options: [:])
    let req = VNDetectHumanRectanglesRequest()
    req.upperBodyOnly = false   // 全身 + 头肩都算:远景背影小人物也要接住
    do { try handler.perform([req]) } catch { return nil }
    return [(path as NSString).lastPathComponent: (req.results ?? []).count]
}

var out: [String: Any] = [:]
for p in args.dropFirst() {
    if let r = detect(p) { for (k, v) in r { out[k] = v } }
}
let data = try! JSONSerialization.data(withJSONObject: out, options: [])
FileHandle.standardOutput.write(data)
