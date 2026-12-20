@testable import Confluence
import XCTest

final class BinanceBridgeTests: XCTestCase {
    /// The example from Binance's API documentation (SIGNED endpoint security).
    func testSignatureMatchesBinanceDocs() {
        let secret = "NhqPtmdSJYdKjVHjA7PZj4Mge3R5YNiP1e3UZjInClVN65XAbvqqM6A7H5fATj0j"
        let query = "symbol=LTCBTC&side=BUY&type=LIMIT&timeInForce=GTC&quantity=1&price=0.1&recvWindow=5000&timestamp=1499827319559"
        XCTAssertEqual(BinanceSigner.signature(query: query, secret: secret), "c8db56825ae71d6d79447849e617115f4a920fa2acdcab2b053c4b2838bd6b71")
    }

    func testOrderValidation() throws {
        let m = try OrderRequest(["symbol": "ETHUSDT", "side": "BUY", "type": "MARKET", "quoteOrderQty": "400.5"])
        XCTAssertEqual(encodeQuery(m.params), "symbol=ETHUSDT&side=BUY&type=MARKET&quoteOrderQty=400.5&newOrderRespType=FULL")
        let l = try OrderRequest(["symbol": "ETHUSDT", "side": "SELL", "type": "LIMIT", "quantity": "0.25", "price": "4000"])
        XCTAssertEqual(encodeQuery(l.params), "symbol=ETHUSDT&side=SELL&type=LIMIT&timeInForce=GTC&quantity=0.25&price=4000&newOrderRespType=FULL")
        XCTAssertTrue(l.summary.contains("Sell 0.25 ETH at limit price 4000 USDT"))
        let bad: [[String: Any]] = [
            ["symbol": "eth", "side": "BUY", "type": "MARKET", "quantity": "1"],
            ["symbol": "ETHUSDT", "side": "HOLD", "type": "MARKET", "quantity": "1"],
            ["symbol": "ETHUSDT", "side": "BUY", "type": "STOP", "quantity": "1"],
            ["symbol": "ETHUSDT", "side": "BUY", "type": "MARKET", "quantity": "1", "quoteOrderQty": "5"],
            ["symbol": "ETHUSDT", "side": "BUY", "type": "MARKET", "quantity": "-1"],
            ["symbol": "ETHUSDT", "side": "BUY", "type": "MARKET", "quantity": "1e5"],
            ["symbol": "ETHUSDT", "side": "BUY", "type": "LIMIT", "quantity": "1"],
            ["symbol": "ETHUSDT&x=1", "side": "BUY", "type": "MARKET", "quantity": "1"],
        ]
        for b in bad { XCTAssertThrowsError(try OrderRequest(b), "\(b)") }
    }
}

final class ReadEndpointTests: XCTestCase {
    func testParamsAreValidated() throws {
        let ep = ReadEndpoint.all["allOrders"]!
        XCTAssertEqual(try ep.params(["symbol": "ETHUSDT", "limit": 50, "evil": "x"]).map { "\($0.0)=\($0.1)" }, ["limit=50", "symbol=ETHUSDT"])
        XCTAssertThrowsError(try ep.params(["symbol": "eth&x"]))
        XCTAssertThrowsError(try ep.params(["limit": 5000]))
        XCTAssertNil(ReadEndpoint.all["withdraw"])
        XCTAssertFalse(ReadEndpoint.all.values.contains { $0.path.contains("withdraw/apply") })
    }
}

final class WithdrawRequestTests: XCTestCase {
    func testValidation() throws {
        let w = try WithdrawRequest(["coin": "ETH", "network": "ETH", "address": "0x1111111111111111111111111111111111111111", "amount": "0.05"])
        XCTAssertEqual(encodeQuery(w.params), "coin=ETH&network=ETH&address=0x1111111111111111111111111111111111111111&amount=0.05&walletType=0")
        XCTAssertTrue(w.summary.contains("cannot be undone"))
        let bad: [[String: Any]] = [
            ["coin": "ETH", "network": "ETH", "address": "0x1&amount=99", "amount": "1"],
            ["coin": "ETH", "network": "", "address": "0x1111111111111111111111111111111111111111", "amount": "1"],
            ["coin": "ETH", "network": "ETH", "address": "0x1111111111111111111111111111111111111111", "amount": "0"],
            ["coin": "ETH", "network": "ETH", "address": "0x1111111111111111111111111111111111111111", "amount": "1", "addressTag": "a b"],
        ]
        for b in bad { XCTAssertThrowsError(try WithdrawRequest(b), "\(b)") }
    }
}

final class NewsFetchTests: XCTestCase {
    func testAllowlist() {
        XCTAssertTrue(NewsFetch.allowed("https://query1.finance.yahoo.com/v8/finance/chart/%5EGSPC?range=1mo&interval=1d"))
        XCTAssertTrue(NewsFetch.allowed("https://news.google.com/rss/search?q=stocks"))
        XCTAssertFalse(NewsFetch.allowed("https://evil.example/rss"))
        XCTAssertFalse(NewsFetch.allowed("https://news.google.com.evil.example/rss/search?q=x"))
        XCTAssertFalse(NewsFetch.allowed("https://api.binance.com/sapi/v1/capital/withdraw/apply"))
    }
}
