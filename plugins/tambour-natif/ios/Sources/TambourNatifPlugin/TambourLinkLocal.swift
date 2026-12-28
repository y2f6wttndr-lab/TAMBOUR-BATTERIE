// TAMBOUR — liaison locale entre iPad TAMBOUR, sans IP multicast.
//
// Ableton Link (LinkKit) envoie son annonce vers 224.76.78.75:20808. Depuis iPadOS 14,
// et plus strictement depuis iPadOS 17, ce multicast exige l'entitlement Apple
// « com.apple.developer.networking.multicast ». Une IPA re-signée avec un Apple ID
// ordinaire ne l'a pas : LinkKit est alors muet et ne voit aucun pair.
//
// Ici, chaque iPad publie un service Bonjour `_tambour-link._udp` et le navigateur
// Bonjour ouvre un canal UDP unicast vers les autres. Bonjour et l'unicast ne demandent
// que l'autorisation « Réseau local » (déjà utilisée par le MIDI réseau de TAMBOUR).
// Le protocole (tempo, grille, lecture/arrêt) est géré par interface/ui-link.js ;
// cette classe ne fait que transporter de petits messages JSON entre les iPads.
import Foundation
import Network

final class TambourLinkLocal {
    static let serviceType = "_tambour-link._udp"
    private static let identityKey = "tambour.link.local.id"
    private static let peerTimeoutMs = 2000.0

    // Toute la vie du transport (listener, browser, connexions, pairs) se passe sur cette
    // file série. poll() y entre de façon synchrone pour rendre un instantané cohérent.
    private let queue = DispatchQueue(label: "tambour.link.local")
    private let identity: String
    private var listener: NWListener?
    private var browser: NWBrowser?
    private var outbound: [String: NWConnection] = [:]
    private var inbound: [ObjectIdentifier: NWConnection] = [:]
    private var peers: [String: (message: [String: Any], receivedNs: UInt64)] = [:]
    private var running = false
    private var lastError = ""

    init() {
        let d = UserDefaults.standard
        if let id = d.string(forKey: TambourLinkLocal.identityKey), id.count >= 8 {
            identity = id
        } else {
            let id = UUID().uuidString.lowercased()
            d.set(id, forKey: TambourLinkLocal.identityKey)
            identity = id
        }
    }

    private var serviceName: String { "TB-" + String(identity.prefix(12)) }

    /// Démarre l'annonce et la découverte. Idempotent tant que le transport tourne.
    @discardableResult
    func start() -> String {
        queue.async { [weak self] in self?.startOnQueue() }
        return identity
    }

    func stop() {
        queue.async { [weak self] in self?.stopOnQueue() }
    }

    /// Envoie le message JSON à toutes les connexions ouvertes (le destinataire ignore son
    /// propre identifiant). L'identifiant et la version sont ajoutés ici.
    func send(json: String) {
        guard let raw = json.data(using: .utf8) else { return }
        queue.async { [weak self] in
            guard let self = self, self.running,
                  var message = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return }
            message["id"] = self.identity
            message["v"] = 1
            guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
            for connection in Array(self.outbound.values) + Array(self.inbound.values) {
                connection.send(content: data, completion: .contentProcessed { _ in })
            }
        }
    }

    /// Dernier message reçu de chaque pair encore frais, avec son âge en millisecondes.
    func poll() -> [String: Any] {
        queue.sync {
            let now = DispatchTime.now().uptimeNanoseconds
            var stale: [String] = []
            var list: [[String: Any]] = []
            for (id, peer) in peers {
                let ageMs = Double(now &- peer.receivedNs) / 1_000_000.0
                if ageMs > Self.peerTimeoutMs {
                    stale.append(id)
                    continue
                }
                var message = peer.message
                message["_ageMs"] = ageMs
                list.append(message)
            }
            for id in stale { peers.removeValue(forKey: id) }
            return ["id": identity, "running": running, "error": lastError, "peers": list]
        }
    }

    // MARK: - Cycle de vie (file série)

    private func startOnQueue() {
        guard !running else { return }
        running = true
        lastError = ""
        peers.removeAll()

        let udp = NWParameters.udp
        udp.allowLocalEndpointReuse = true
        do {
            let l = try NWListener(using: udp, on: .any)
            listener = l
            l.service = NWListener.Service(name: serviceName, type: Self.serviceType)
            l.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
            l.stateUpdateHandler = { [weak self] state in
                guard let self = self, self.running else { return }
                switch state {
                case .ready:
                    self.lastError = ""
                case .waiting(let error):
                    self.lastError = "ÉCOUTE LINK TAMBOUR : \(error)"
                case .failed(let error):
                    self.lastError = "ÉCOUTE LINK TAMBOUR : \(error)"
                    self.stopOnQueue()
                default:
                    break
                }
            }
            l.start(queue: queue)
        } catch {
            lastError = "DÉMARRAGE LINK TAMBOUR : \(error)"
            running = false
            return
        }

        let browseParams = NWParameters()
        let b = NWBrowser(for: .bonjour(type: Self.serviceType, domain: nil), using: browseParams)
        browser = b
        b.browseResultsChangedHandler = { [weak self] results, _ in
            guard let self = self, self.running else { return }
            self.updateResults(results)
        }
        b.stateUpdateHandler = { [weak self] state in
            guard let self = self, self.running else { return }
            switch state {
            case .ready:
                self.lastError = ""
            case .waiting(let error):
                self.lastError = "DÉCOUVERTE LINK TAMBOUR : \(error)"
            case .failed(let error):
                self.lastError = "DÉCOUVERTE LINK TAMBOUR : \(error)"
            default:
                break
            }
        }
        b.start(queue: queue)
    }

    private func stopOnQueue() {
        guard running || listener != nil || browser != nil else { return }
        running = false
        lastError = ""
        let l = listener; listener = nil; l?.cancel()
        let b = browser; browser = nil; b?.cancel()
        let outs = Array(outbound.values); outbound.removeAll()
        for c in outs { c.cancel() }
        let ins = Array(inbound.values); inbound.removeAll()
        for c in ins { c.cancel() }
        peers.removeAll()
    }

    // MARK: - Découverte et connexions

    private func updateResults(_ results: Set<NWBrowser.Result>) {
        var alive = Set<String>()
        for result in results {
            guard case let .service(name, _, _, _) = result.endpoint else { continue }
            if name == serviceName { continue }
            alive.insert(name)
            if outbound[name] == nil { dial(result.endpoint, name: name) }
        }
        for name in Array(outbound.keys) where !alive.contains(name) {
            if let c = outbound.removeValue(forKey: name) { c.cancel() }
        }
    }

    private func dial(_ endpoint: NWEndpoint, name: String) {
        let connection = NWConnection(to: endpoint, using: .udp)
        outbound[name] = connection
        attach(connection)
    }

    private func accept(_ connection: NWConnection) {
        inbound[ObjectIdentifier(connection)] = connection
        attach(connection)
    }

    private func attach(_ connection: NWConnection) {
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self = self, let connection = connection else { return }
            switch state {
            case .ready:
                self.receive(on: connection)
            case .failed, .cancelled:
                self.drop(connection)
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    private func receive(on connection: NWConnection) {
        connection.receiveMessage { [weak self, weak connection] data, _, _, error in
            guard let self = self, let connection = connection else { return }
            if let data = data, !data.isEmpty { self.handle(data) }
            if error != nil {
                self.drop(connection)
            } else {
                self.receive(on: connection)
            }
        }
    }

    private func drop(_ connection: NWConnection) {
        inbound.removeValue(forKey: ObjectIdentifier(connection))
        if let name = outbound.first(where: { $0.value === connection })?.key {
            outbound.removeValue(forKey: name)
        }
    }

    private func handle(_ data: Data) {
        guard let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = message["id"] as? String, !id.isEmpty, id != identity else { return }
        peers[id] = (message: message, receivedNs: DispatchTime.now().uptimeNanoseconds)
    }
}
