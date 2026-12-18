// SPDX-License-Identifier: FSL-1.1-ALv2
// Copyright 2026 ZHC Lab Scientific
import Darwin
import Foundation

private let rootFD: Int32 = 3
private let directoryFlags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
private let inputLimit = 16 * 1024
private let outputLimit = 16 * 1024 * 1024
private let entryLimit = 100_000
private let componentLimit = 128
private let maxSafeInteger: Int64 = 9_007_199_254_740_991
private let maxDateMilliseconds = 8_640_000_000_000_000.0

private enum Failure: String, Error {
    case request, refused, changed, limit, io
}

private struct Request: Decodable {
    let v: Int
    let components: [String]
}

private enum Kind: String, Encodable {
    case dir, file, link, other
}

private struct Row: Encodable {
    let name: String
    let kind: Kind
    var size: Int64? = nil
    var mtimeMs: Double? = nil
}

private struct Identity: Equatable {
    let dev: dev_t
    let ino: ino_t

    init(_ value: stat) {
        dev = value.st_dev
        ino = value.st_ino
    }
}

private func kind(_ metadata: stat) -> Kind {
    switch metadata.st_mode & S_IFMT {
    case S_IFDIR: return .dir
    case S_IFREG: return .file
    case S_IFLNK: return .link
    default: return .other
    }
}

private func readRequest() throws -> Request {
    guard CommandLine.arguments.count == 2, CommandLine.arguments[1] == "--protocol=1" else {
        throw Failure.request
    }
    var data = Data()
    while let chunk = try FileHandle.standardInput.read(upToCount: min(4096, inputLimit + 1 - data.count)),
          !chunk.isEmpty {
        data.append(chunk)
        if data.count > inputLimit { throw Failure.limit }
    }
    guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          Set(object.keys) == Set(["v", "components"]),
          let request = try? JSONDecoder().decode(Request.self, from: data),
          request.v == 1
    else { throw Failure.request }
    guard request.components.count <= componentLimit else { throw Failure.limit }
    for name in request.components {
        let bytes = name.utf8
        guard !bytes.isEmpty, bytes.count <= Int(NAME_MAX), name != ".", name != "..",
              !bytes.contains(0), !bytes.contains(47)
        else { throw Failure.request }
    }
    return request
}

private func folderStat(_ fd: Int32, error: Failure) throws -> stat {
    var seen = stat()
    guard fstat(fd, &seen) == 0, kind(seen) == .dir else { throw error }
    return seen
}

private func openFolder(_ parent: Int32, _ name: String) -> Int32 {
    name.withCString { openat(parent, $0, directoryFlags) }
}

private func childStat(_ parent: Int32, _ name: String) throws -> stat {
    var result = stat()
    let rc = name.withCString { fstatat(parent, $0, &result, AT_SYMLINK_NOFOLLOW) }
    if rc == 0 { return result }
    throw ChildError(code: errno)
}

private struct ChildError: Error {
    let code: Int32
}

private func readableFileStat(_ parent: Int32, _ name: String, _ initial: stat) throws -> stat? {
    let accessible = name.withCString { faccessat(parent, $0, R_OK, AT_EACCESS | AT_SYMLINK_NOFOLLOW) }
    if accessible != 0 {
        if errno == ENOENT { throw ChildError(code: ENOENT) }
        return nil
    }
    let current = try childStat(parent, name)
    guard Identity(current) == Identity(initial), kind(current) == .file, current.st_nlink == 1 else {
        return nil
    }
    return current
}

private func readableFolderStat(_ parent: Int32, _ name: String, _ initial: stat) throws -> stat? {
    let child = openFolder(parent, name)
    if child < 0 {
        if errno == ENOENT { throw ChildError(code: ENOENT) }
        return nil
    }
    defer { _ = close(child) }
    let current = try folderStat(child, error: .refused)
    guard Identity(current) == Identity(initial) else { return nil }
    return current
}

private func describeChild(_ parent: Int32, _ device: dev_t, _ name: String) -> Row? {
    let bare = Row(name: name, kind: .other)
    do {
        let initial = try childStat(parent, name)
        let initialKind = kind(initial)
        if initialKind == .link { return Row(name: name, kind: .link) }
        guard initial.st_dev == device else { return bare }
        let current: stat?
        switch initialKind {
        case .file:
            guard initial.st_nlink == 1 else { return bare }
            current = try readableFileStat(parent, name, initial)
        case .dir:
            current = try readableFolderStat(parent, name, initial)
        case .link, .other:
            return bare
        }
        guard let current, current.st_size >= 0, current.st_size <= maxSafeInteger else { return bare }
        let time = Double(current.st_mtimespec.tv_sec) * 1000 +
            Double(current.st_mtimespec.tv_nsec) / 1_000_000
        guard time.isFinite, abs(time) <= maxDateMilliseconds else { return bare }
        return Row(name: name, kind: initialKind, size: current.st_size, mtimeMs: time)
    } catch let failure as ChildError {
        return failure.code == ENOENT ? nil : bare
    } catch {
        return bare
    }
}

private func list(_ request: Request) throws -> Data {
    let root = try folderStat(rootFD, error: .refused)
    var fds = [rootFD]
    var identities = [Identity(root)]
    defer { for fd in fds.dropFirst().reversed() { _ = close(fd) } }

    for name in request.components {
        let child = openFolder(fds[fds.count - 1], name)
        guard child >= 0 else { throw Failure.refused }
        fds.append(child)
        let opened = try folderStat(child, error: .refused)
        guard opened.st_dev == root.st_dev else { throw Failure.refused }
        identities.append(Identity(opened))
    }
    let parent = fds[fds.count - 1]
    let cursor = openFolder(parent, ".")
    guard cursor >= 0 else { throw Failure.refused }
    guard let directory = fdopendir(cursor) else {
        _ = close(cursor)
        throw Failure.io
    }
    defer { _ = closedir(directory) }

    var reply = Data("{\"v\":1,\"ok\":true,\"rows\":[".utf8)
    let trailerLimit = 80
    let encoder = JSONEncoder()
    var scanned = 0
    var emitted = 0
    while true {
        errno = 0
        guard let entry = readdir(directory) else {
            if errno != 0 { throw Failure.io }
            break
        }
        let length = Int(entry.pointee.d_namlen)
        guard length > 0, length <= Int(NAME_MAX) else { throw Failure.io }
        let name: String? = withUnsafeBytes(of: &entry.pointee.d_name) { raw in
            let bytes = raw.prefix(length)
            guard !bytes.contains(0), !bytes.contains(47) else { return nil }
            return String(bytes: bytes, encoding: .utf8)
        }
        if name == "." || name == ".." { continue }
        scanned += 1
        guard scanned <= entryLimit else { throw Failure.limit }
        guard let name, let row = describeChild(parent, root.st_dev, name) else { continue }
        let encoded = try encoder.encode(row)
        let separator = emitted == 0 ? 0 : 1
        guard reply.count + separator + encoded.count + trailerLimit <= outputLimit else {
            throw Failure.limit
        }
        if separator != 0 { reply.append(44) }
        reply.append(encoded)
        emitted += 1
    }

    guard Identity(try folderStat(rootFD, error: .changed)) == identities[0] else {
        throw Failure.changed
    }
    for (index, name) in request.components.enumerated() {
        guard let bound = try? childStat(fds[index], name), kind(bound) == .dir,
              Identity(bound) == identities[index + 1],
              Identity(try folderStat(fds[index + 1], error: .changed)) == identities[index + 1]
        else { throw Failure.changed }
    }
    let leaf = try folderStat(parent, error: .changed)
    guard Identity(leaf) == identities[identities.count - 1] else { throw Failure.changed }
    let dev = UInt64(truncatingIfNeeded: leaf.st_dev)
    let ino = UInt64(truncatingIfNeeded: leaf.st_ino)
    let end = Data("],\"leaf\":{\"dev\":\"\(dev)\",\"ino\":\"\(ino)\"}}\n".utf8)
    guard reply.count + end.count <= outputLimit else { throw Failure.limit }
    reply.append(end)
    return reply
}

private func reply() -> Data {
    do {
        return try list(readRequest())
    } catch let failure as Failure {
        return Data("{\"v\":1,\"ok\":false,\"code\":\"\(failure.rawValue)\"}\n".utf8)
    } catch {
        return Data("{\"v\":1,\"ok\":false,\"code\":\"io\"}\n".utf8)
    }
}

do {
    try FileHandle.standardOutput.write(contentsOf: reply())
} catch {
    exit(1)
}
