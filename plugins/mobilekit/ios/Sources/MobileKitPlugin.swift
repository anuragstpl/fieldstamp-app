import AVFoundation
import CoreLocation
import Photos
import StoreKit
import SwiftRs
import Tauri
import UIKit
import WebKit

class BannerArgs: Decodable {
  let adUnitId: String
  let background: String?
}

class BarsArgs: Decodable {
  let dark: Bool
}

class AwakeArgs: Decodable {
  let on: Bool
}

class GeocodeArgs: Decodable {
  let lat: Double
  let lon: Double
}

class GalleryArgs: Decodable {
  let path: String
  let album: String
  let name: String?
  let takenMs: Double?
}

class ShareArgs: Decodable {
  let paths: [String]
  let uris: [String]?
  let mime: String?
  let title: String?
}

class MapsArgs: Decodable {
  let lat: Double
  let lon: Double
  let label: String
}

class PermissionsArgs: Decodable {
  let permissions: [String]?
}

struct DeviceInfo: Encodable {
  let sdk: Int
  let model: String
}

struct PermissionState: Encodable {
  let camera: String
  let location: String
  let storage: String
}

struct Fix: Encodable {
  let lat: Double
  let lon: Double
  let accuracy: Double
  let alt: Double?
  let speed: Double?
  let time: Double
  let provider: String
  let stale: Bool
}

struct Heading: Encodable {
  let deg: Double
  let trueNorth: Bool
}

struct Providers: Encodable {
  let gps: Bool
  let network: Bool
  let started: Bool
  let compass: Bool
}

struct AddressResult: Encodable {
  let line: String
  let short: String
  let country: String
  let locality: String
}

struct GalleryResult: Encodable {
  let uri: String
}

struct Layout: Encodable {
  let top: Double
  let bottom: Double
  let banner: Double
}

/// Native helpers for the app's web screens: AdMob bottom banner, safe-area
/// layout, keep-awake, camera/location permissions, GPS and compass, address lookup,
/// saving to Photos and the share sheet.
///
/// Google's ads SDK ships as a binary xcframework, which only the app target can
/// link, so the banner itself lives in the app (`src-tauri/ios-native`, class
/// `AppBannerProvider`) and this plugin calls it through the Objective-C runtime.
class MobileKitPlugin: Plugin {
  weak var webView: WKWebView?
  var bannerHeight: Double = 0
  var bannerShown = false

  @objc public override func load(webview: WKWebView) {
    self.webView = webview
  }

  private func layout() -> Layout {
    let insets = webView?.window?.safeAreaInsets ?? .zero
    return Layout(
      top: Double(insets.top),
      bottom: Double(insets.bottom),
      banner: bannerShown ? bannerHeight : 0)
  }

  private func sendLayout() {
    try? trigger("layout", data: layout())
  }

  private func bannerProvider() -> AnyObject? {
    return NSClassFromString("AppBannerProvider")
  }

  @objc public func getLayout(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(self.layout()) }
  }

  @objc public func showBanner(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BannerArgs.self)
    DispatchQueue.main.async {
      guard let webView = self.webView, let host = webView.superview else {
        invoke.reject("The app view is not ready yet")
        return
      }
      guard let provider = self.bannerProvider() else {
        invoke.reject("Ads are not set up in this build (run scripts/ios-add-admob.rb)")
        return
      }
      let options = NSMutableDictionary()
      options["adUnitId"] = args.adUnitId
      options["host"] = host
      if let vc = self.manager.viewController { options["root"] = vc }
      if let hex = args.background, let color = UIColor(hex: hex) { options["background"] = color }
      let result = provider.perform(NSSelectorFromString("show:"), with: options)
      let height = (result?.takeUnretainedValue() as? NSNumber)?.doubleValue ?? 0
      self.bannerHeight = height
      self.bannerShown = height > 0
      self.sendLayout()
      invoke.resolve(self.layout())
    }
  }

  @objc public func hideBanner(_ invoke: Invoke) {
    DispatchQueue.main.async {
      _ = self.bannerProvider()?.perform(NSSelectorFromString("hide"))
      self.bannerShown = false
      self.sendLayout()
      invoke.resolve(self.layout())
    }
  }

  /// Status bar text colour follows the view controller; dark screens want light text.
  @objc public func setSystemBars(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(BarsArgs.self)
    DispatchQueue.main.async {
      self.manager.viewController?.overrideUserInterfaceStyle = args.dark ? .dark : .light
      self.manager.viewController?.setNeedsStatusBarAppearanceUpdate()
      invoke.resolve()
    }
  }

  /// The App Store's rating prompt. Apple decides whether it appears (at most three
  /// times a year per person), so this always resolves, shown or not.
  @objc public func requestReview(_ invoke: Invoke) throws {
    DispatchQueue.main.async {
      if let scene = UIApplication.shared.connectedScenes
        .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene
      {
        if #available(iOS 16.0, *) {
          AppStore.requestReview(in: scene)
        } else {
          SKStoreReviewController.requestReview(in: scene)
        }
      }
      invoke.resolve()
    }
  }

  @objc public func keepAwake(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(AwakeArgs.self)
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = args.on
      invoke.resolve()
    }
  }

  @objc public func deviceInfo(_ invoke: Invoke) {
    invoke.resolve(DeviceInfo(sdk: 0, model: UIDevice.current.model))
  }

  // MARK: Permissions (camera, location)

  private func cameraState() -> String {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .authorized: return "granted"
    case .denied, .restricted: return "denied"
    default: return "prompt"
    }
  }

  private func locationState() -> String {
    let status: CLAuthorizationStatus
    if #available(iOS 14.0, *) {
      status = locationManager.authorizationStatus
    } else {
      status = CLLocationManager.authorizationStatus()
    }
    switch status {
    case .authorizedAlways, .authorizedWhenInUse: return "granted"
    case .denied, .restricted: return "denied"
    default: return "prompt"
    }
  }

  private func permissionState() -> PermissionState {
    return PermissionState(camera: cameraState(), location: locationState(), storage: "granted")
  }

  @objc public override func checkPermissions(_ invoke: Invoke) {
    DispatchQueue.main.async { invoke.resolve(self.permissionState()) }
  }

  @objc public override func requestPermissions(_ invoke: Invoke) {
    let wanted = (try? invoke.parseArgs(PermissionsArgs.self))?.permissions ?? ["camera", "location"]
    DispatchQueue.main.async {
      let group = DispatchGroup()
      if wanted.contains("camera") && self.cameraState() == "prompt" {
        group.enter()
        AVCaptureDevice.requestAccess(for: .video) { _ in group.leave() }
      }
      if wanted.contains("location") && self.locationState() == "prompt" {
        group.enter()
        self.pendingAuth.append { group.leave() }
        self.locationManager.requestWhenInUseAuthorization()
      }
      group.notify(queue: .main) { invoke.resolve(self.permissionState()) }
    }
  }

  // MARK: Location and heading

  lazy var locationManager: CLLocationManager = {
    let m = CLLocationManager()
    m.delegate = self
    m.desiredAccuracy = kCLLocationAccuracyBest
    m.headingFilter = 1
    return m
  }()
  var pendingAuth: [() -> Void] = []

  @objc public func locationStart(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if self.locationState() != "granted" {
        invoke.reject("permission")
        return
      }
      self.locationManager.startUpdatingLocation()
      let compass = CLLocationManager.headingAvailable()
      if compass { self.locationManager.startUpdatingHeading() }
      if let l = self.locationManager.location { self.send(l, stale: true) }
      invoke.resolve(Providers(gps: CLLocationManager.locationServicesEnabled(), network: true, started: true, compass: compass))
    }
  }

  @objc public func locationStop(_ invoke: Invoke) {
    DispatchQueue.main.async {
      self.locationManager.stopUpdatingLocation()
      self.locationManager.stopUpdatingHeading()
      invoke.resolve()
    }
  }

  private func send(_ l: CLLocation, stale: Bool = false) {
    let fix = Fix(
      lat: l.coordinate.latitude, lon: l.coordinate.longitude,
      accuracy: l.horizontalAccuracy >= 0 ? l.horizontalAccuracy : 9999,
      alt: l.verticalAccuracy >= 0 ? l.altitude : nil,
      speed: l.speed >= 0 ? l.speed : nil,
      time: l.timestamp.timeIntervalSince1970 * 1000,
      provider: "gps", stale: stale)
    try? trigger("location", data: fix)
  }

  @objc public func geocode(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(GeocodeArgs.self)
    CLGeocoder().reverseGeocodeLocation(CLLocation(latitude: args.lat, longitude: args.lon)) { places, error in
      guard let p = places?.first else {
        invoke.reject(error?.localizedDescription ?? "No address here")
        return
      }
      let street = [p.subThoroughfare, p.thoroughfare].compactMap { $0 }.joined(separator: " ")
      var parts: [String] = []
      if let n = p.name, n != street { parts.append(n) }
      for x in [street, p.subLocality, p.locality, p.administrativeArea, p.postalCode] {
        if let x = x, !x.isEmpty, !parts.contains(x) { parts.append(x) }
      }
      let short = parts.joined(separator: ", ")
      invoke.resolve(AddressResult(
        line: short + (p.country.map { ", " + $0 } ?? ""), short: short,
        country: p.country ?? "", locality: p.locality ?? ""))
    }
  }

  // MARK: Gallery, sharing, maps

  @objc public func saveToGallery(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(GalleryArgs.self)
    let url = URL(fileURLWithPath: args.path)
    let albumName = args.album.components(separatedBy: "/").last ?? "FieldStamp"
    PHPhotoLibrary.requestAuthorization(for: .readWrite) { status in
      guard status == .authorized || status == .limited else {
        invoke.reject("photos")
        return
      }
      var placeholder: PHObjectPlaceholder?
      PHPhotoLibrary.shared().performChanges({
        guard let req = PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: url) else { return }
        placeholder = req.placeholderForCreatedAsset
        let found = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .any, options: nil)
        var album: PHAssetCollection?
        found.enumerateObjects { c, _, stop in
          if c.localizedTitle == albumName { album = c; stop.pointee = true }
        }
        if let a = album, let p = placeholder {
          PHAssetCollectionChangeRequest(for: a)?.addAssets([p] as NSArray)
        } else if let p = placeholder {
          let create = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(withTitle: albumName)
          create.addAssets([p] as NSArray)
        }
      }) { ok, error in
        if ok, let id = placeholder?.localIdentifier {
          invoke.resolve(GalleryResult(uri: "ph://" + id))
        } else {
          invoke.reject(error?.localizedDescription ?? "Could not save to Photos")
        }
      }
    }
  }

  @objc public func shareFiles(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ShareArgs.self)
    DispatchQueue.main.async {
      let items: [Any] = args.paths.map { URL(fileURLWithPath: $0) }
      guard !items.isEmpty, let vc = self.manager.viewController else {
        invoke.reject("Nothing to share")
        return
      }
      let sheet = UIActivityViewController(activityItems: items, applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = vc.view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 80, width: 1, height: 1)
      vc.present(sheet, animated: true)
      invoke.resolve()
    }
  }

  @objc public func openMaps(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(MapsArgs.self)
    var c = URLComponents(string: "https://maps.apple.com/")!
    c.queryItems = [URLQueryItem(name: "ll", value: "\(args.lat),\(args.lon)"), URLQueryItem(name: "q", value: args.label.isEmpty ? "Photo" : args.label)]
    DispatchQueue.main.async {
      if let url = c.url { UIApplication.shared.open(url) }
      invoke.resolve()
    }
  }

  @objc public func openSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
      invoke.resolve()
    }
  }
}

extension MobileKitPlugin: CLLocationManagerDelegate {
  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    if let l = locations.last { send(l) }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
    let trueNorth = newHeading.trueHeading >= 0
    let deg = trueNorth ? newHeading.trueHeading : newHeading.magneticHeading
    try? trigger("heading", data: Heading(deg: deg, trueNorth: trueNorth))
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    try? trigger("providers", data: Providers(gps: CLLocationManager.locationServicesEnabled(), network: true, started: false, compass: CLLocationManager.headingAvailable()))
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let waiting = pendingAuth
    pendingAuth = []
    waiting.forEach { $0() }
  }

  func locationManager(_ manager: CLLocationManager, didChangeAuthorization status: CLAuthorizationStatus) {
    locationManagerDidChangeAuthorization(manager)
  }
}

extension UIColor {
  convenience init?(hex: String) {
    var s = hex.trimmingCharacters(in: .whitespaces)
    if s.hasPrefix("#") { s.removeFirst() }
    guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
    self.init(
      red: CGFloat((v >> 16) & 0xFF) / 255,
      green: CGFloat((v >> 8) & 0xFF) / 255,
      blue: CGFloat(v & 0xFF) / 255,
      alpha: 1)
  }
}

@_cdecl("init_plugin_mobilekit")
func initPlugin() -> Plugin {
  return MobileKitPlugin()
}
