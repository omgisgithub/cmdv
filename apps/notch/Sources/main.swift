import AppKit
import Carbon.HIToolbox
import Foundation
import WebKit

enum NotchMode {
    case collapsed
    case peek
    case expanded
}

final class NotchPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

final class DropNotchView: NSView {
    var onDropText: ((String) -> Void)?
    var onDropImageFile: ((URL) -> Void)?
    var onClick: (() -> Void)?
    var onDragHoverChanged: ((Bool) -> Void)?

    private var dragActive = false

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.black.cgColor
        layer?.cornerRadius = 22
        layer?.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        layer?.masksToBounds = true
        registerForDraggedTypes([.fileURL, .string, .png, .tiff])
    }

    required init?(coder: NSCoder) { fatalError() }

    override func mouseDown(with event: NSEvent) {
        onClick?()
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        dragActive = true
        onDragHoverChanged?(true)
        layer?.borderWidth = 1.5
        layer?.borderColor = NSColor(calibratedRed: 0.78, green: 0.98, blue: 0.31, alpha: 0.9).cgColor
        return .copy
    }

    override func draggingExited(_ sender: NSDraggingInfo?) {
        dragActive = false
        onDragHoverChanged?(false)
        layer?.borderWidth = 0
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        dragActive = false
        layer?.borderWidth = 0
        let pb = sender.draggingPasteboard

        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           let first = urls.first {
            let ext = first.pathExtension.lowercased()
            if ["png", "jpg", "jpeg", "webp", "heic"].contains(ext) {
                onDropImageFile?(first)
                return true
            }
            if let text = try? String(contentsOf: first, encoding: .utf8), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                onDropText?(text)
                return true
            }
        }

        if let str = pb.string(forType: .string), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            onDropText?(str)
            return true
        }
        return false
    }
}

final class CmdVNotchController: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private var panel: NotchPanel!
    private var container: DropNotchView!
    private var webView: WKWebView!
    private var webWidth: NSLayoutConstraint!
    private var webHeight: NSLayoutConstraint!
    /// Room left at the top of the expanded panel for the hardware notch.
    private let notchInset: CGFloat = 28
    private var collapsedBar: NSView!
    private var collapsedLeftLabel: NSTextField!
    private var collapsedRightLabel: NSTextField!
    private var peekView: NSView!
    private var peekTitle: NSTextField!
    private var peekSub: NSTextField!
    private var statusItem: NSStatusItem!

    private var mode: NotchMode = .collapsed
    private var ambientMode: String = "idle"
    private var ambientLabel: String = ""
    private var pageReady = false
    private var pendingScripts: [String] = []

    private var optionHoldWork: DispatchWorkItem?
    private var optionHeldForPeek = false
    private var hotKeyRef: EventHotKeyRef?
    private var mousePollTimer: Timer?
    private var clickOutsideMonitor: Any?

    private let appUrlString: String = {
        let base = ProcessInfo.processInfo.environment["CMDV_URL"] ?? "http://127.0.0.1:8792"
        return base.contains("?") ? "\(base)&surface=notch" : "\(base)?surface=notch"
    }()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMenuBar()
        setupNotchPanel()
        registerGlobalHotKey()
        setupOptionHoldMonitor()
        setupTopEdgeDragWatcher()
        applyMode(.collapsed, animated: false)
        if let out = ProcessInfo.processInfo.environment["CMDV_NOTCH_SELFTEST"], !out.isEmpty {
            runSelfTest(writingTo: out)
        }
    }

    /// `CMDV_NOTCH_SELFTEST=/path/shot.png CmdVNotch`: opens the panel, pastes a sample, prints the sizes
    /// the panel and the page ended up with, saves what the page shows, and quits.
    private func runSelfTest(writingTo path: String) {
        func say(_ line: String) {
            print(line)
            fflush(stdout)
        }
        func waitForPage(_ tries: Int, then: @escaping () -> Void) {
            if pageReady || tries <= 0 { then(); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { waitForPage(tries - 1, then: then) }
        }
        waitForPage(40) { [weak self] in
            guard let self else { return }
            say("pageReady=\(self.pageReady)")
            self.applyMode(.expanded, animated: true)
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) {
                self.evalJS("window.__cmdvInjectClip && window.__cmdvInjectClip({text: 'Fix this before Thu 3pm PST pls: thesysdev/openui#1869. Budget 4h.', forceNew: true});")
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 6.0) {
                say("panel=\(Int(self.panel.frame.width))x\(Int(self.panel.frame.height)) container=\(Int(self.container.bounds.width))x\(Int(self.container.bounds.height)) webView=\(Int(self.webView.frame.origin.x)),\(Int(self.webView.frame.origin.y)) \(Int(self.webView.frame.width))x\(Int(self.webView.frame.height))")
                let probe = "JSON.stringify({w: innerWidth, h: innerHeight, pageW: document.documentElement.scrollWidth, surface: document.documentElement.dataset.surface || '', tiles: document.querySelectorAll('.tile').length, proofBottom: Math.round(document.querySelector('.proof')?.getBoundingClientRect().bottom ?? -1)})"
                self.webView.evaluateJavaScript(probe) { value, _ in
                    say("page=\(value as? String ?? "no answer")")
                    self.webView.takeSnapshot(with: nil) { image, error in
                        if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff), let png = rep.representation(using: .png, properties: [:]) {
                            try? png.write(to: URL(fileURLWithPath: path))
                            say("snapshot=\(path)")
                        } else {
                            say("snapshot failed: \(error?.localizedDescription ?? "no image")")
                        }
                        NSApp.terminate(nil)
                    }
                }
            }
        }
    }

    private func hardwareNotchWidth(for screen: NSScreen) -> CGFloat {
        if #available(macOS 12.0, *),
           let left = screen.auxiliaryTopLeftArea,
           let right = screen.auxiliaryTopRightArea,
           left.width > 0 && right.width > 0 {
            let gap = screen.frame.width - left.width - right.width
            return max(160, min(280, gap))
        }
        return 190
    }

    private func panelFrame(for targetMode: NotchMode) -> NSRect {
        let screen = NSScreen.main ?? NSScreen.screens[0]
        let sf = screen.frame
        let notchW = hardwareNotchWidth(for: screen)

        let width: CGFloat
        let height: CGFloat
        switch targetMode {
        case .collapsed:
            if ambientMode == "focus" || ambientMode == "merge" {
                width = notchW + 190
                height = 36
            } else {
                width = notchW + 76
                height = 32
            }
        case .peek:
            width = 470
            height = 128
        case .expanded:
            width = min(880, sf.width - 64)
            height = min(590, sf.height - 96)
        }

        let x = sf.midX - width / 2.0
        let y = sf.maxY - height
        return NSRect(x: round(x), y: round(y), width: round(width), height: round(height))
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusItem.button?.title = "⌘V"
        statusItem.button?.font = NSFont.monospacedSystemFont(ofSize: 12, weight: .semibold)

        let menu = NSMenu()
        menu.addItem(withTitle: "Paste Clipboard into Notch (⌥⌘V)", action: #selector(pasteFromMenu), keyEquivalent: "")
        menu.addItem(withTitle: "Toggle Notch Workbench", action: #selector(toggleExpanded), keyEquivalent: "")
        menu.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: "Quit ⌘V Notch", action: #selector(quitApp), keyEquivalent: "q")
        for item in menu.items { item.target = self }
        statusItem.menu = menu
    }

    private func setupNotchPanel() {
        let frame = panelFrame(for: .collapsed)
        panel = NotchPanel(
            contentRect: frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.level = .statusBar
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isMovableByWindowBackground = false

        container = DropNotchView(frame: NSRect(origin: .zero, size: frame.size))
        container.autoresizingMask = [.width, .height]
        container.onClick = { [weak self] in
            guard let self else { return }
            if self.mode == .collapsed {
                self.applyMode(.expanded, animated: true)
            } else if self.mode == .peek {
                self.injectClipboardAndExpand()
            }
        }
        container.onDropText = { [weak self] text in
            self?.injectTextAndExpand(text)
        }
        container.onDropImageFile = { [weak self] url in
            self?.injectImageFileAndExpand(url)
        }
        container.onDragHoverChanged = { [weak self] hovering in
            guard let self else { return }
            if hovering && self.mode == .collapsed {
                self.applyMode(.peek, animated: true)
            }
        }
        panel.contentView = container

        // 1. Collapsed Ambient Ears (flush left & right of camera notch)
        collapsedBar = NSView(frame: container.bounds)
        collapsedBar.autoresizingMask = [.width, .height]

        collapsedLeftLabel = NSTextField(labelWithString: "⌘V")
        collapsedLeftLabel.font = NSFont.monospacedSystemFont(ofSize: 11, weight: .semibold)
        collapsedLeftLabel.textColor = NSColor(white: 0.72, alpha: 1)
        collapsedLeftLabel.translatesAutoresizingMaskIntoConstraints = false

        collapsedRightLabel = NSTextField(labelWithString: "")
        collapsedRightLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
        collapsedRightLabel.textColor = NSColor(calibratedRed: 0.78, green: 0.98, blue: 0.31, alpha: 1)
        collapsedRightLabel.alignment = .right
        collapsedRightLabel.translatesAutoresizingMaskIntoConstraints = false

        collapsedBar.addSubview(collapsedLeftLabel)
        collapsedBar.addSubview(collapsedRightLabel)
        NSLayoutConstraint.activate([
            collapsedLeftLabel.leadingAnchor.constraint(equalTo: collapsedBar.leadingAnchor, constant: 14),
            collapsedLeftLabel.centerYAnchor.constraint(equalTo: collapsedBar.centerYAnchor),
            collapsedRightLabel.trailingAnchor.constraint(equalTo: collapsedBar.trailingAnchor, constant: -14),
            collapsedRightLabel.centerYAnchor.constraint(equalTo: collapsedBar.centerYAnchor),
        ])
        container.addSubview(collapsedBar)

        // 2. Peek Drop / Paste Shelf (Hold ⌥ or drag file to notch)
        peekView = NSView(frame: container.bounds)
        peekView.autoresizingMask = [.width, .height]
        peekView.isHidden = true

        peekTitle = NSTextField(labelWithString: "Paste or drop anything")
        peekTitle.font = NSFont.systemFont(ofSize: 17, weight: .semibold)
        peekTitle.textColor = .white
        peekTitle.translatesAutoresizingMaskIntoConstraints = false

        peekSub = NSTextField(labelWithString: "Text, screenshot, receipt, or press ⌥⌘V · Click to paste")
        peekSub.font = NSFont.systemFont(ofSize: 12, weight: .regular)
        peekSub.textColor = NSColor(white: 0.62, alpha: 1)
        peekSub.translatesAutoresizingMaskIntoConstraints = false

        let badge = NSTextField(labelWithString: " ⌘V ")
        badge.font = NSFont.monospacedSystemFont(ofSize: 14, weight: .bold)
        badge.textColor = .white
        badge.wantsLayer = true
        badge.layer?.cornerRadius = 7
        badge.layer?.borderWidth = 1.5
        badge.layer?.borderColor = NSColor.white.withAlphaComponent(0.75).cgColor
        badge.alignment = .center
        badge.translatesAutoresizingMaskIntoConstraints = false

        peekView.addSubview(peekTitle)
        peekView.addSubview(peekSub)
        peekView.addSubview(badge)
        NSLayoutConstraint.activate([
            peekTitle.leadingAnchor.constraint(equalTo: peekView.leadingAnchor, constant: 24),
            peekTitle.topAnchor.constraint(equalTo: peekView.topAnchor, constant: 48),
            peekSub.leadingAnchor.constraint(equalTo: peekTitle.leadingAnchor),
            peekSub.topAnchor.constraint(equalTo: peekTitle.bottomAnchor, constant: 4),
            badge.trailingAnchor.constraint(equalTo: peekView.trailingAnchor, constant: -24),
            badge.centerYAnchor.constraint(equalTo: peekTitle.centerYAnchor, constant: 8),
            badge.widthAnchor.constraint(equalToConstant: 52),
            badge.heightAnchor.constraint(equalToConstant: 32),
        ])
        container.addSubview(peekView)

        // 3. Expanded Live OpenUI WKWebView
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "cmdv")
        let full = panelFrame(for: .expanded)
        webView = WKWebView(frame: NSRect(x: 0, y: 0, width: full.width, height: full.height - notchInset), configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.setValue(false, forKey: "drawsBackground")
        webView.isHidden = true
        container.addSubview(webView)
        // The page keeps the size of the open panel and hangs from its top, below the hardware notch.
        // The panel grows around it. (Resizing the page with the panel made it twice the panel's size:
        // only its bottom left corner was on screen.)
        webWidth = webView.widthAnchor.constraint(equalToConstant: full.width)
        webHeight = webView.heightAnchor.constraint(equalToConstant: full.height - notchInset)
        NSLayoutConstraint.activate([
            webView.centerXAnchor.constraint(equalTo: container.centerXAnchor),
            webView.topAnchor.constraint(equalTo: container.topAnchor, constant: notchInset),
            webWidth,
            webHeight,
        ])

        if let url = URL(string: appUrlString) {
            webView.load(URLRequest(url: url))
        }

        // Collapse when clicking outside expanded notch
        clickOutsideMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            guard let self, self.mode == .expanded else { return }
            let loc = NSEvent.mouseLocation
            if !self.panel.frame.contains(loc) {
                self.applyMode(.collapsed, animated: true)
            }
        }

        // Handle local Cmd+V and Esc when panel is focused
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] ev in
            guard let self else { return ev }
            if ev.keyCode == 53 { // Escape
                self.applyMode(.collapsed, animated: true)
                return nil
            }
            if ev.modifierFlags.contains(.command), ev.charactersIgnoringModifiers?.lowercased() == "v", self.mode == .peek {
                self.injectClipboardAndExpand()
                return nil
            }
            return ev
        }

        panel.orderFrontRegardless()
    }

    private func applyMode(_ next: NotchMode, animated: Bool) {
        mode = next
        let targetFrame = panelFrame(for: next)
        collapsedBar.isHidden = (next != .collapsed)
        peekView.isHidden = (next != .peek)
        webView.isHidden = (next != .expanded)

        if next == .expanded {
            // The open panel can differ from screen to screen: the page takes its size, less the notch inset.
            webWidth.constant = targetFrame.width
            webHeight.constant = targetFrame.height - notchInset
            NSApp.activate(ignoringOtherApps: true)
            panel.makeKeyAndOrderFront(nil)
        }

        if animated {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.24
                ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
                panel.animator().setFrame(targetFrame, display: true)
            }
        } else {
            panel.setFrame(targetFrame, display: true)
        }
    }

    // ---- Global Hotkey: ⌥⌘V (Option + Command + V) via Carbon (no Accessibility prompt needed) ---
    private func registerGlobalHotKey() {
        let hotKeyID = EventHotKeyID(signature: 0x434D4456, id: 1) // 'CMDV'
        var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))

        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        InstallEventHandler(
            GetApplicationEventTarget(),
            { _, _, userData in
                guard let userData else { return noErr }
                let ctrl = Unmanaged<CmdVNotchController>.fromOpaque(userData).takeUnretainedValue()
                DispatchQueue.main.async {
                    ctrl.injectClipboardAndExpand()
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            nil
        )

        // kVK_ANSI_V = 9
        RegisterEventHotKey(
            UInt32(kVK_ANSI_V),
            UInt32(cmdKey | optionKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    // ---- Hold ⌥ Option (~220ms) to peek the Drop/Paste tray -------------------------------------
    private func setupOptionHoldMonitor() {
        let handler: (NSEvent) -> Void = { [weak self] ev in
            guard let self else { return }
            let flags = ev.modifierFlags.intersection(.deviceIndependentFlagsMask)
            if flags == .option {
                if self.mode == .collapsed && self.optionHoldWork == nil {
                    let work = DispatchWorkItem { [weak self] in
                        guard let self else { return }
                        self.optionHeldForPeek = true
                        self.applyMode(.peek, animated: true)
                    }
                    self.optionHoldWork = work
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.22, execute: work)
                }
            } else {
                self.optionHoldWork?.cancel()
                self.optionHoldWork = nil
                if self.optionHeldForPeek && self.mode == .peek {
                    self.optionHeldForPeek = false
                    self.applyMode(.collapsed, animated: true)
                }
            }
        }
        NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: handler)
        NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { ev in
            handler(ev)
            return ev
        }
    }

    // ---- Top-center hover watcher (auto-opens Drop tray when dragging a file up to the Notch) ---
    private func setupTopEdgeDragWatcher() {
        mousePollTimer = Timer.scheduledTimer(withTimeInterval: 0.14, repeats: true) { [weak self] _ in
            guard let self, self.mode == .collapsed else { return }
            guard NSEvent.pressedMouseButtons != 0 else { return }
            let screen = NSScreen.main ?? NSScreen.screens[0]
            let loc = NSEvent.mouseLocation
            let nearTop = loc.y >= screen.frame.maxY - 14
            let nearCenter = abs(loc.x - screen.frame.midX) <= 140
            if nearTop && nearCenter {
                self.applyMode(.peek, animated: true)
            }
        }
    }

    // ---- Clipboard & File Injection into live React/OpenUI WebView ------------------------------
    private func evalJS(_ script: String) {
        if pageReady {
            webView.evaluateJavaScript(script, completionHandler: nil)
        } else {
            pendingScripts.append(script)
        }
    }

    private func injectClipboardAndExpand() {
        let pb = NSPasteboard.general
        if let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL],
           let first = urls.first {
            let ext = first.pathExtension.lowercased()
            if ["png", "jpg", "jpeg", "webp"].contains(ext) {
                injectImageFileAndExpand(first)
                return
            }
            // A copied file also puts its Finder icon on the pasteboard: reading on would show the icon.
            // A text file is read; any other file is named back on the page.
            let textExts: Set<String> = ["txt", "md", "markdown", "csv", "tsv", "json", "log", "yml", "yaml", "toml", "ini", "env", "xml", "html", "css", "js", "ts", "tsx", "py", "rb", "go", "rs", "sh", "sql", "ics", "vcf"]
            if textExts.contains(ext), let data = try? Data(contentsOf: first), data.count < 2_000_000,
               let text = String(data: data, encoding: .utf8), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                injectTextAndExpand(text)
                return
            }
            injectUnreadFileAndExpand(first)
            return
        }
        if let pngData = pb.data(forType: .png) {
            injectImageDataAndExpand(pngData, mediaType: "image/png", fileName: "clipboard.png")
            return
        }
        if let tiff = pb.data(forType: .tiff),
           let rep = NSBitmapImageRep(data: tiff),
           let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85]) {
            injectImageDataAndExpand(jpeg, mediaType: "image/jpeg", fileName: "clipboard.jpg")
            return
        }
        if let str = pb.string(forType: .string), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let html = pb.string(forType: .html)
            injectTextAndExpand(str, html: html)
            return
        }
        applyMode(.expanded, animated: true)
    }

    private func injectUnreadFileAndExpand(_ url: URL) {
        applyMode(.expanded, animated: true)
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let type = url.pathExtension.lowercased() == "pdf" ? "application/pdf" : ""
        let payload: [String: Any] = ["file": ["name": url.lastPathComponent, "type": type, "size": size]]
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let json = String(data: data, encoding: .utf8) {
            evalJS("window.__cmdvInjectClip && window.__cmdvInjectClip(\(json));")
        }
    }

    private func injectTextAndExpand(_ text: String, html: String? = nil) {
        applyMode(.expanded, animated: true)
        var payload: [String: Any] = ["text": text]
        if let html { payload["html"] = html }
        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let json = String(data: data, encoding: .utf8) {
            evalJS("window.__cmdvInjectClip && window.__cmdvInjectClip(\(json));")
        }
    }

    private func injectImageFileAndExpand(_ url: URL) {
        guard let raw = try? Data(contentsOf: url) else { return }
        let ext = url.pathExtension.lowercased()
        let mime = ext == "png" ? "image/png" : ext == "webp" ? "image/webp" : "image/jpeg"
        injectImageDataAndExpand(raw, mediaType: mime, fileName: url.lastPathComponent)
    }

    private func injectImageDataAndExpand(_ data: Data, mediaType: String, fileName: String) {
        applyMode(.expanded, animated: true)
        let b64 = data.base64EncodedString()
        let dataUrl = "data:\(mediaType);base64,\(b64)"
        let payload: [String: Any] = [
            "imageDataUrl": dataUrl,
            "mediaType": mediaType,
            "fileName": fileName,
            "forceNew": true,
        ]
        if let jsonData = try? JSONSerialization.data(withJSONObject: payload),
           let json = String(data: jsonData, encoding: .utf8) {
            evalJS("window.__cmdvInjectClip && window.__cmdvInjectClip(\(json));")
        }
    }

    // ---- WKNavigationDelegate & WKScriptMessageHandler ------------------------------------------
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        pageReady = true
        for s in pendingScripts {
            webView.evaluateJavaScript(s, completionHandler: nil)
        }
        pendingScripts.removeAll()
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
        if type == "dismiss" {
            applyMode(.collapsed, animated: true)
        } else if type == "copy", let text = body["text"] as? String {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        } else if type == "open", let raw = body["url"] as? String, let url = URL(string: raw),
                  let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
            // The page has no tabs to open a link in: it goes to the default browser.
            NSWorkspace.shared.open(url)
        } else if type == "save", let text = body["text"] as? String, let rawName = body["name"] as? String {
            // A file the page made, such as a calendar entry: written to a temporary folder and opened, so
            // Calendar offers to add it. Only plain names with a known extension are accepted.
            let name = rawName.replacingOccurrences(of: "/", with: "-")
            guard name.hasSuffix(".ics"), text.utf8.count < 64_000 else { return }
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
            if (try? text.write(to: url, atomically: true, encoding: .utf8)) != nil {
                NSWorkspace.shared.open(url)
            }
        } else if type == "ambient" {
            let nextMode = body["mode"] as? String ?? "idle"
            let nextLabel = body["label"] as? String ?? ""
            if nextMode != ambientMode || nextLabel != ambientLabel {
                ambientMode = nextMode
                ambientLabel = nextLabel
                if ambientMode == "focus" {
                    collapsedRightLabel.stringValue = "● \(ambientLabel)"
                    collapsedRightLabel.textColor = NSColor(calibratedRed: 0.78, green: 0.98, blue: 0.31, alpha: 1)
                } else if ambientMode == "merge" {
                    collapsedRightLabel.stringValue = "◆ MERGE"
                    collapsedRightLabel.textColor = NSColor(calibratedRed: 0.84, green: 0.76, blue: 1.0, alpha: 1)
                } else {
                    collapsedRightLabel.stringValue = ""
                }
                if mode == .collapsed {
                    applyMode(.collapsed, animated: true)
                }
            }
        }
    }

    // ---- Menu actions ---------------------------------------------------------------------------
    @objc private func pasteFromMenu() { injectClipboardAndExpand() }
    @objc private func toggleExpanded() {
        applyMode(mode == .expanded ? .collapsed : .expanded, animated: true)
    }
    @objc private func openInBrowser() {
        if let url = URL(string: appUrlString.replacingOccurrences(of: "?surface=notch", with: "")) {
            NSWorkspace.shared.open(url)
        }
    }
    @objc private func quitApp() { NSApp.terminate(nil) }
}

// A link with target="_blank" asks for a new window, which the panel does not have: it opens in the default browser.
extension CmdVNotchController: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http" {
            NSWorkspace.shared.open(url)
        }
        return nil
    }
}

let app = NSApplication.shared
let controller = CmdVNotchController()
app.delegate = controller
app.run()
