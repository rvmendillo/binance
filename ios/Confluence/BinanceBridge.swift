import CryptoKit
import Foundation
import LocalAuthentication
import Security
import UIKit
import WebKit

/// Native side of the Binance account features.
///
/// The API secret lives only here, in the iOS Keychain (this device only). The web
/// page never sees it: it asks for account data and order checks through the
/// "binance" message handler, and every real order or cancellation is shown in a
/// native confirmation dialog built from the validated order fields. Nothing is ever
/// sent to Binance's order endpoint without the user tapping Confirm. There is no
/// automatic trading anywhere in the app.

enum BridgeError: LocalizedError {
    case message(String)
    var errorDescription: String? {
        if case let .message(m) = self { return m }
        return nil
    }
}

enum Keychain {
    static let service = "app.confluence.binance"

    static func save(_ value: String, account: String) throws {
        delete(account: account)
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        ]
        let status = SecItemAdd(query as CFDictionary, nil)
        guard status == errSecSuccess else { throw BridgeError.message("Could not save to the Keychain (\(status)).") }
    }

    static func load(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func delete(account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
    }
}

/// HMAC-SHA256 request signing as Binance documents it.
enum BinanceSigner {
    static func signature(query: String, secret: String) -> String {
        let mac = HMAC<SHA256>.authenticationCode(for: Data(query.utf8), using: SymmetricKey(data: Data(secret.utf8)))
        return mac.map { String(format: "%02x", $0) }.joined()
    }
}

/// A validated spot order. Only these fields can ever reach Binance.
struct OrderRequest: Equatable {
    let symbol: String
    let side: String // BUY | SELL
    let type: String // MARKET | LIMIT
    let quantity: String?
    let quoteOrderQty: String?
    let price: String?

    private static let decimal = try! NSRegularExpression(pattern: "^[0-9]{1,16}(\\.[0-9]{1,16})?$")
    private static let symbolRe = try! NSRegularExpression(pattern: "^[A-Z0-9]{5,20}$")

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    private static func positive(_ s: String?) -> String? {
        guard let s, matches(decimal, s), let v = Double(s), v > 0 else { return nil }
        return s
    }

    init(_ args: [String: Any]) throws {
        guard let symbol = args["symbol"] as? String, Self.matches(Self.symbolRe, symbol) else { throw BridgeError.message("Invalid symbol.") }
        guard let side = args["side"] as? String, side == "BUY" || side == "SELL" else { throw BridgeError.message("Side must be BUY or SELL.") }
        guard let type = args["type"] as? String, type == "MARKET" || type == "LIMIT" else { throw BridgeError.message("Type must be MARKET or LIMIT.") }
        let qty = Self.positive(args["quantity"] as? String)
        let quote = Self.positive(args["quoteOrderQty"] as? String)
        let price = Self.positive(args["price"] as? String)
        if type == "LIMIT" {
            guard qty != nil, price != nil, quote == nil else { throw BridgeError.message("A limit order needs a quantity and a price.") }
        } else {
            guard (qty == nil) != (quote == nil), price == nil else { throw BridgeError.message("A market order needs either a quantity or an amount to spend.") }
        }
        self.symbol = symbol
        self.side = side
        self.type = type
        quantity = qty
        quoteOrderQty = quote
        self.price = price
    }

    /// Query parameters in a fixed order.
    var params: [(String, String)] {
        var p: [(String, String)] = [("symbol", symbol), ("side", side), ("type", type)]
        if type == "LIMIT" { p.append(("timeInForce", "GTC")) }
        if let quantity { p.append(("quantity", quantity)) }
        if let quoteOrderQty { p.append(("quoteOrderQty", quoteOrderQty)) }
        if let price { p.append(("price", price)) }
        p.append(("newOrderRespType", "FULL"))
        return p
    }

    /// Text for the confirmation dialog, built only from validated fields.
    var summary: String {
        let base = symbol.hasSuffix("USDT") ? String(symbol.dropLast(4)) : symbol
        let what: String
        if let quantity { what = "\(quantity) \(base)" } else { what = "\(quoteOrderQty ?? "?") USDT of \(base)" }
        let how = type == "LIMIT" ? "at limit price \(price ?? "?") USDT" : "at market price"
        return "\(side == "BUY" ? "Buy" : "Sell") \(what) \(how).\n\nThis is a REAL order on your Binance account."
    }
}

func encodeQuery(_ items: [(String, String)]) -> String {
    var allowed = CharacterSet.alphanumerics
    allowed.insert(charactersIn: "-._~")
    return items.map { "\($0.0)=\($0.1.addingPercentEncoding(withAllowedCharacters: allowed) ?? $0.1)" }.joined(separator: "&")
}

@MainActor
final class BinanceBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var webView: WKWebView?
    private let base = "https://api.binance.com"
    private var timeOffsetMs: Int64 = 0
    private var timeSynced = false
    private static let keyAccount = "apiKey"
    private static let secretAccount = "apiSecret"

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        let body = message.body as? [String: Any] ?? [:]
        Task {
            do {
                replyHandler(try await self.handle(body), nil)
            } catch {
                replyHandler(nil, error.localizedDescription)
            }
        }
    }

    private func handle(_ body: [String: Any]) async throws -> String {
        guard let op = body["op"] as? String else { throw BridgeError.message("Missing operation.") }
        let args = body["args"] as? [String: Any] ?? [:]
        switch op {
        case "status":
            let key = Keychain.load(account: Self.keyAccount)
            return json(["connected": key != nil && Keychain.load(account: Self.secretAccount) != nil, "apiKey": key.map(mask) ?? ""])
        case "saveKeys":
            guard let key = (args["apiKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), key.count >= 16,
                  let secret = (args["secret"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), secret.count >= 16
            else { throw BridgeError.message("Enter both the API key and the secret key.") }
            try Keychain.save(key, account: Self.keyAccount)
            try Keychain.save(secret, account: Self.secretAccount)
            do {
                return try await signed("GET", "/sapi/v1/account/apiRestrictions", [])
            } catch {
                Keychain.delete(account: Self.keyAccount)
                Keychain.delete(account: Self.secretAccount)
                throw error
            }
        case "clearKeys":
            Keychain.delete(account: Self.keyAccount)
            Keychain.delete(account: Self.secretAccount)
            return json(["connected": false])
        case "restrictions":
            return try await signed("GET", "/sapi/v1/account/apiRestrictions", [])
        case "account":
            return try await signed("GET", "/api/v3/account", [("omitZeroBalances", "true")])
        case "myTrades":
            let order = try OrderRequest(["symbol": args["symbol"] ?? "", "side": "BUY", "type": "MARKET", "quoteOrderQty": "1"])
            return try await signed("GET", "/api/v3/myTrades", [("symbol", order.symbol), ("limit", "50")])
        case "openOrders":
            return try await signed("GET", "/api/v3/openOrders", [])
        case "fetchText":
            // public market news and index prices; only these exact URL prefixes are fetched
            guard let raw = args["url"] as? String, NewsFetch.allowed(raw), let url = URL(string: raw) else { throw BridgeError.message("URL not allowed.") }
            var req = URLRequest(url: url, timeoutInterval: 20)
            req.setValue("Mozilla/5.0 (iPhone) Confluence", forHTTPHeaderField: "User-Agent")
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else { throw BridgeError.message("News source returned HTTP \((resp as? HTTPURLResponse)?.statusCode ?? 0).") }
            // wrapped in JSON like every other reply
            let text = String(decoding: data.prefix(2_000_000), as: UTF8.self)
            return String(decoding: try JSONSerialization.data(withJSONObject: ["text": text]), as: UTF8.self)
        case "read":
            // read-only endpoints from a fixed list; parameters are validated
            guard let name = args["endpoint"] as? String, let ep = ReadEndpoint.all[name] else { throw BridgeError.message("Unknown endpoint.") }
            return try await signed(ep.method, ep.path, try ep.params(args))
        case "cancelAll":
            let symbol = try validSymbol(args["symbol"])
            guard try await confirm(title: "Cancel all orders?", message: "Cancel every open order on \(symbol)?", action: "Cancel all") else {
                throw BridgeError.message("Kept the orders.")
            }
            return try await signed("DELETE", "/api/v3/openOrders", [("symbol", symbol)])
        case "placeOco":
            let symbol = try validSymbol(args["symbol"])
            let qty = try validDecimal(args["quantity"], "quantity")
            let take = try validDecimal(args["takeProfit"], "take-profit price")
            let stop = try validDecimal(args["stopPrice"], "stop price")
            let limit = try validDecimal(args["stopLimit"], "stop limit price")
            guard let t = Double(take), let st = Double(stop), let l = Double(limit), t > st, l <= st else {
                throw BridgeError.message("Take-profit must be above the stop, and the stop limit at or below the stop.")
            }
            let base = symbol.hasSuffix("USDT") ? String(symbol.dropLast(4)) : symbol
            let msg = "Sell \(qty) \(base): take profit at \(take) USDT, or stop out at \(stop) USDT (limit \(limit)).\n\nThis is a REAL order on your Binance account."
            guard try await confirm(title: "Confirm stop + target", message: msg, action: "Place") else { throw BridgeError.message("Order cancelled. Nothing was sent.") }
            return try await signed("POST", "/api/v3/orderList/oco", [
                ("symbol", symbol), ("side", "SELL"), ("quantity", qty),
                ("aboveType", "LIMIT_MAKER"), ("abovePrice", take),
                ("belowType", "STOP_LOSS_LIMIT"), ("belowStopPrice", stop), ("belowPrice", limit), ("belowTimeInForce", "GTC"),
            ])
        case "withdraw":
            let w = try WithdrawRequest(args)
            guard try await confirm(title: "Withdraw \(w.amount) \(w.coin)?", message: w.summary, action: "Withdraw") else {
                throw BridgeError.message("Withdrawal cancelled. Nothing was sent.")
            }
            try await authenticate("Approve withdrawing \(w.amount) \(w.coin)")
            return try await signed("POST", "/sapi/v1/capital/withdraw/apply", w.params)
        case "ethStake", "ethRedeem":
            let amount = try validDecimal(args["amount"], "amount")
            let stake = op == "ethStake"
            let msg = stake ? "Stake \(amount) ETH in Binance ETH staking (you receive WBETH)." : "Redeem \(amount) WBETH back to ETH."
            guard try await confirm(title: stake ? "Stake ETH?" : "Redeem WBETH?", message: msg, action: stake ? "Stake" : "Redeem") else {
                throw BridgeError.message("Cancelled. Nothing was sent.")
            }
            return try await signed("POST", stake ? "/sapi/v2/eth-staking/eth/stake" : "/sapi/v1/eth-staking/eth/redeem", [("amount", amount)])
        case "testOrder":
            let order = try OrderRequest(args)
            return try await signed("POST", "/api/v3/order/test", order.params.filter { $0.0 != "newOrderRespType" })
        case "placeOrder":
            let order = try OrderRequest(args)
            guard try await confirm(title: "Confirm real order", message: order.summary, action: order.side == "BUY" ? "Buy" : "Sell") else {
                throw BridgeError.message("Order cancelled. Nothing was sent.")
            }
            return try await signed("POST", "/api/v3/order", order.params)
        case "cancelOrder":
            let check = try OrderRequest(["symbol": args["symbol"] ?? "", "side": "BUY", "type": "MARKET", "quoteOrderQty": "1"])
            guard let id = args["orderId"] as? Int, id > 0 else { throw BridgeError.message("Invalid order id.") }
            guard try await confirm(title: "Cancel order?", message: "Cancel open order \(id) on \(check.symbol)?", action: "Cancel order") else {
                throw BridgeError.message("Kept the order.")
            }
            return try await signed("DELETE", "/api/v3/order", [("symbol", check.symbol), ("orderId", String(id))])
        default:
            throw BridgeError.message("Unknown operation.")
        }
    }

    /// Face ID / Touch ID / passcode, required for every withdrawal.
    private func authenticate(_ reason: String) async throws {
        let ctx = LAContext()
        var err: NSError?
        guard ctx.canEvaluatePolicy(.deviceOwnerAuthentication, error: &err) else {
            throw BridgeError.message("Set a passcode on this iPhone to allow withdrawals.")
        }
        do {
            _ = try await ctx.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)
        } catch {
            throw BridgeError.message("Not approved. Nothing was sent.")
        }
    }

    private func validSymbol(_ v: Any?) throws -> String {
        try OrderRequest(["symbol": v ?? "", "side": "BUY", "type": "MARKET", "quoteOrderQty": "1"]).symbol
    }

    private func validDecimal(_ v: Any?, _ what: String) throws -> String {
        guard let s = v as? String, s.range(of: "^[0-9]{1,16}(\\.[0-9]{1,16})?$", options: .regularExpression) != nil, (Double(s) ?? 0) > 0 else {
            throw BridgeError.message("Invalid \(what).")
        }
        return s
    }

    private func mask(_ k: String) -> String { k.count > 8 ? "\(k.prefix(4))…\(k.suffix(4))" : "…" }

    private func json(_ obj: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: obj)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
    }

    private func syncTime() async {
        guard let url = URL(string: base + "/api/v3/time"), let (data, _) = try? await URLSession.shared.data(from: url),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let server = obj["serverTime"] as? Int64
        else { return }
        timeOffsetMs = server - Int64(Date().timeIntervalSince1970 * 1000)
        timeSynced = true
    }

    private func signed(_ method: String, _ path: String, _ params: [(String, String)], retried: Bool = false) async throws -> String {
        guard let key = Keychain.load(account: Self.keyAccount), let secret = Keychain.load(account: Self.secretAccount) else {
            throw BridgeError.message("Connect your Binance API key first.")
        }
        if !timeSynced { await syncTime() }
        let ts = Int64(Date().timeIntervalSince1970 * 1000) + timeOffsetMs
        let query = encodeQuery(params + [("recvWindow", "5000"), ("timestamp", String(ts))])
        let full = query + "&signature=" + BinanceSigner.signature(query: query, secret: secret)
        guard let url = URL(string: "\(base)\(path)?\(full)") else { throw BridgeError.message("Bad request.") }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue(key, forHTTPHeaderField: "X-MBX-APIKEY")
        let (data, resp) = try await URLSession.shared.data(for: req)
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        let text = String(data: data, encoding: .utf8) ?? ""
        if status == 200 { return text.isEmpty ? "{}" : text }
        let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let code = obj?["code"] as? Int ?? 0
        if code == -1021, !retried {
            await syncTime()
            return try await signed(method, path, params, retried: true)
        }
        let msg = obj?["msg"] as? String ?? "HTTP \(status)"
        throw BridgeError.message("Binance: \(msg)\(code != 0 ? " (\(code))" : "")")
    }

    private func confirm(title: String, message: String, action: String) async throws -> Bool {
        guard var top = webView?.window?.rootViewController else { throw BridgeError.message("Cannot show the confirmation.") }
        while let next = top.presentedViewController { top = next }
        let presenter = top
        return await withCheckedContinuation { cont in
            let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Don't send", style: .cancel) { _ in cont.resume(returning: false) })
            alert.addAction(UIAlertAction(title: action, style: .destructive) { _ in cont.resume(returning: true) })
            presenter.present(alert, animated: true)
        }
    }
}

/// Read-only Binance endpoints the page may ask for. Nothing here moves funds.
struct ReadEndpoint {
    let method: String
    let path: String
    /// Allowed parameters: name -> kind ("symbol", "asset", "limit").
    let allowed: [String: String]

    static let all: [String: ReadEndpoint] = [
        "allOrders": ReadEndpoint(method: "GET", path: "/api/v3/allOrders", allowed: ["symbol": "symbol", "limit": "limit"]),
        "myTrades": ReadEndpoint(method: "GET", path: "/api/v3/myTrades", allowed: ["symbol": "symbol", "limit": "limit"]),
        "commission": ReadEndpoint(method: "GET", path: "/api/v3/account/commission", allowed: ["symbol": "symbol"]),
        "orderRateLimit": ReadEndpoint(method: "GET", path: "/api/v3/rateLimit/order", allowed: [:]),
        "tradeFee": ReadEndpoint(method: "GET", path: "/sapi/v1/asset/tradeFee", allowed: ["symbol": "symbol"]),
        "accountStatus": ReadEndpoint(method: "GET", path: "/sapi/v1/account/status", allowed: [:]),
        "tradingStatus": ReadEndpoint(method: "GET", path: "/sapi/v1/account/apiTradingStatus", allowed: [:]),
        "depositHistory": ReadEndpoint(method: "GET", path: "/sapi/v1/capital/deposit/hisrec", allowed: ["coin": "asset", "limit": "limit"]),
        "withdrawHistory": ReadEndpoint(method: "GET", path: "/sapi/v1/capital/withdraw/history", allowed: ["coin": "asset", "limit": "limit"]),
        "dividends": ReadEndpoint(method: "GET", path: "/sapi/v1/asset/assetDividend", allowed: ["asset": "asset", "limit": "limit"]),
        "fundingWallet": ReadEndpoint(method: "POST", path: "/sapi/v1/asset/get-funding-asset", allowed: ["asset": "asset"]),
        "userAssets": ReadEndpoint(method: "POST", path: "/sapi/v3/asset/getUserAsset", allowed: ["asset": "asset"]),
        "earnFlexible": ReadEndpoint(method: "GET", path: "/sapi/v1/simple-earn/flexible/position", allowed: ["asset": "asset"]),
        "earnLocked": ReadEndpoint(method: "GET", path: "/sapi/v1/simple-earn/locked/position", allowed: ["asset": "asset"]),
        "ethStakingAccount": ReadEndpoint(method: "GET", path: "/sapi/v2/eth-staking/account", allowed: [:]),
        "ethStakingHistory": ReadEndpoint(method: "GET", path: "/sapi/v1/eth-staking/eth/history/stakingHistory", allowed: ["size": "limit"]),
        "ethRewards": ReadEndpoint(method: "GET", path: "/sapi/v1/eth-staking/eth/history/rewardsHistory", allowed: ["size": "limit"]),
        "wbethRate": ReadEndpoint(method: "GET", path: "/sapi/v1/eth-staking/eth/history/rateHistory", allowed: ["size": "limit"]),
        "withdrawAddresses": ReadEndpoint(method: "GET", path: "/sapi/v1/capital/withdraw/address/list", allowed: [:]),
        "coinConfig": ReadEndpoint(method: "GET", path: "/sapi/v1/capital/config/getall", allowed: [:]),
        "dustAssets": ReadEndpoint(method: "POST", path: "/sapi/v1/asset/dust-btc", allowed: [:]),
        "convertHistory": ReadEndpoint(method: "GET", path: "/sapi/v1/convert/tradeFlow", allowed: [:]),
    ]

    func params(_ args: [String: Any]) throws -> [(String, String)] {
        var out: [(String, String)] = []
        for (name, kind) in allowed.sorted(by: { $0.key < $1.key }) {
            guard let raw = args[name] else { continue }
            let v = "\(raw)"
            let ok: Bool
            switch kind {
            case "symbol": ok = v.range(of: "^[A-Z0-9]{5,20}$", options: .regularExpression) != nil
            case "asset": ok = v.range(of: "^[A-Z0-9]{2,12}$", options: .regularExpression) != nil
            default: ok = Int(v).map { $0 >= 1 && $0 <= 1000 } ?? false
            }
            guard ok else { throw BridgeError.message("Invalid \(name).") }
            out.append((name, v))
        }
        if path == "/sapi/v1/convert/tradeFlow" {
            let now = Int64(Date().timeIntervalSince1970 * 1000)
            out += [("startTime", String(now - 29 * 86_400_000)), ("endTime", String(now))]
        }
        return out
    }
}

/// A validated withdrawal. Only these fields can reach Binance.
struct WithdrawRequest: Equatable {
    let coin: String
    let network: String
    let address: String
    let addressTag: String?
    let amount: String

    init(_ a: [String: Any]) throws {
        func m(_ v: Any?, _ re: String) -> String? {
            guard let s = v as? String, s.range(of: re, options: .regularExpression) != nil else { return nil }
            return s
        }
        guard let coin = m(a["coin"], "^[A-Z0-9]{2,12}$") else { throw BridgeError.message("Invalid coin.") }
        guard let network = m(a["network"], "^[A-Z0-9_]{2,20}$") else { throw BridgeError.message("Choose a network.") }
        guard let address = m(a["address"], "^[A-Za-z0-9:_.-]{10,128}$") else { throw BridgeError.message("Invalid address.") }
        guard let amount = m(a["amount"], "^[0-9]{1,16}(\\.[0-9]{1,16})?$"), (Double(amount) ?? 0) > 0 else { throw BridgeError.message("Invalid amount.") }
        let tagRaw = (a["addressTag"] as? String) ?? ""
        if !tagRaw.isEmpty, m(tagRaw, "^[A-Za-z0-9]{1,64}$") == nil { throw BridgeError.message("Invalid memo / tag.") }
        self.coin = coin
        self.network = network
        self.address = address
        addressTag = tagRaw.isEmpty ? nil : tagRaw
        self.amount = amount
    }

    var params: [(String, String)] {
        var p = [("coin", coin), ("network", network), ("address", address), ("amount", amount)]
        if let addressTag { p.append(("addressTag", addressTag)) }
        p.append(("walletType", "0"))
        return p
    }

    var summary: String {
        "Send \(amount) \(coin) on the \(network) network to:\n\n\(address)\(addressTag.map { "\nMemo/tag: \($0)" } ?? "")\n\nCheck every character. Sending to a wrong address or network loses the funds. This cannot be undone."
    }
}

enum NewsFetch {
    static let prefixes = [
        "https://feeds.finance.yahoo.com/rss/2.0/headline?",
        "https://feeds.content.dowjones.io/public/rss/",
        "https://news.google.com/rss/search?",
        "https://query1.finance.yahoo.com/v8/finance/chart/",
    ]
    static func allowed(_ url: String) -> Bool {
        prefixes.contains { url.hasPrefix($0) } && !url.contains("@") && !url.contains("\\")
    }
}
