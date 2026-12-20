package com.anuragstpl.mobilekit

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Address
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Looper
import android.provider.MediaStore
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.Permission
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.ads.AdRequest
import com.google.android.gms.ads.AdSize
import com.google.android.gms.ads.AdView
import com.google.android.gms.ads.MobileAds
import com.google.android.play.core.review.ReviewManagerFactory
import java.io.File
import java.io.IOException
import java.util.Locale

@InvokeArg
class BannerArgs {
    var adUnitId: String = ""
    var background: String? = null
}

@InvokeArg
class BarsArgs {
    var dark: Boolean = false
}

@InvokeArg
class AwakeArgs {
    var on: Boolean = false
}

@InvokeArg
class GeocodeArgs {
    var lat: Double = 0.0
    var lon: Double = 0.0
}

@InvokeArg
class GalleryArgs {
    var path: String = ""
    var album: String = "FieldStamp"
    var name: String = ""
    var takenMs: Long = 0
}

@InvokeArg
class ShareArgs {
    var paths: Array<String> = arrayOf()
    var uris: Array<String> = arrayOf()
    var mime: String = "image/jpeg"
    var title: String = ""
}

@InvokeArg
class MapsArgs {
    var lat: Double = 0.0
    var lon: Double = 0.0
    var label: String = ""
}

@InvokeArg
class SettingsArgs {
    var which: String = "app"
}

/**
 * Native helpers for FieldStamp's web screens.
 *
 * Layout and banner: the app draws edge to edge, so the screens need to know how much
 * room the status bar, navigation bar and banner take: that is the `layout` object
 * (`top`, `bottom`, `banner`, in CSS pixels), sent as an event whenever it changes.
 *
 * Location: GPS and network fixes from the platform LocationManager (no Google Play
 * services needed), sent as `location` events; the compass direction the camera faces
 * comes from the rotation-vector sensor, corrected to true north, as `heading` events.
 */
@TauriPlugin(
    permissions = [
        Permission(
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
            alias = "location"
        ),
        Permission(strings = [Manifest.permission.CAMERA], alias = "camera"),
        Permission(strings = [Manifest.permission.WRITE_EXTERNAL_STORAGE], alias = "storage")
    ]
)
class MobileKitPlugin(private val activity: Activity) : Plugin(activity) {
    private var bannerBox: FrameLayout? = null
    private var adView: AdView? = null
    private var adsStarted = false
    private var insetTop = 0
    private var insetBottom = 0
    private var bannerHeight = 0

    private val density: Float
        get() = activity.resources.displayMetrics.density

    override fun load(webView: WebView) {
        super.load(webView)
        ViewCompat.setOnApplyWindowInsetsListener(webView) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            insetTop = bars.top
            insetBottom = bars.bottom
            bannerBox?.let { box ->
                (box.layoutParams as? FrameLayout.LayoutParams)?.let {
                    it.bottomMargin = insetBottom
                    box.layoutParams = it
                }
            }
            sendLayout()
            insets
        }
        webView.post { ViewCompat.requestApplyInsets(webView) }
    }

    // ---- Layout and banner ----------------------------------------------------------

    private fun layout(): JSObject {
        val d = density
        val showing = bannerBox?.visibility == View.VISIBLE
        return JSObject().apply {
            put("top", insetTop / d)
            put("bottom", insetBottom / d)
            put("banner", if (showing) bannerHeight / d else 0f)
        }
    }

    private fun sendLayout() = trigger("layout", layout())

    @Command
    fun getLayout(invoke: Invoke) {
        activity.runOnUiThread { invoke.resolve(layout()) }
    }

    @Command
    fun showBanner(invoke: Invoke) {
        val args = invoke.parseArgs(BannerArgs::class.java)
        activity.runOnUiThread {
            try {
                if (!adsStarted) {
                    MobileAds.initialize(activity) {}
                    adsStarted = true
                }
                var box = bannerBox
                if (box == null) {
                    box = FrameLayout(activity)
                    val lp = FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.WRAP_CONTENT,
                        Gravity.BOTTOM
                    )
                    lp.bottomMargin = insetBottom
                    activity.findViewById<ViewGroup>(android.R.id.content).addView(box, lp)

                    val widthDp = (activity.resources.displayMetrics.widthPixels / density).toInt()
                    val size = AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(activity, widthDp)
                    val ad = AdView(activity)
                    ad.adUnitId = args.adUnitId
                    ad.setAdSize(size)
                    box.addView(
                        ad,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT,
                            Gravity.CENTER_HORIZONTAL
                        )
                    )
                    bannerHeight = size.getHeightInPixels(activity)
                    box.minimumHeight = bannerHeight
                    ad.loadAd(AdRequest.Builder().build())
                    bannerBox = box
                    adView = ad
                }
                args.background?.let { c -> runCatching { box.setBackgroundColor(Color.parseColor(c)) } }
                box.visibility = View.VISIBLE
                adView?.resume()
                sendLayout()
                invoke.resolve(layout())
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not show the banner")
            }
        }
    }

    @Command
    fun hideBanner(invoke: Invoke) {
        activity.runOnUiThread {
            bannerBox?.visibility = View.GONE
            adView?.pause()
            sendLayout()
            invoke.resolve(layout())
        }
    }

    @Command
    fun setSystemBars(invoke: Invoke) {
        val args = invoke.parseArgs(BarsArgs::class.java)
        activity.runOnUiThread {
            val c = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            c.isAppearanceLightStatusBars = !args.dark
            c.isAppearanceLightNavigationBars = !args.dark
            invoke.resolve()
        }
    }

    /**
     * Google Play's in-app review card. Google decides whether it actually appears
     * (it caps how often a person sees it), so this always resolves, shown or not.
     */
    @Command
    fun requestReview(invoke: Invoke) {
        activity.runOnUiThread {
            try {
                val manager = ReviewManagerFactory.create(activity)
                manager.requestReviewFlow().addOnCompleteListener { request ->
                    if (request.isSuccessful) {
                        manager.launchReviewFlow(activity, request.result)
                            .addOnCompleteListener { invoke.resolve() }
                    } else {
                        invoke.resolve()
                    }
                }
            } catch (e: Exception) {
                invoke.resolve()
            }
        }
    }

    @Command
    fun keepAwake(invoke: Invoke) {
        val args = invoke.parseArgs(AwakeArgs::class.java)
        activity.runOnUiThread {
            if (args.on) {
                activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            invoke.resolve()
        }
    }

    @Command
    fun deviceInfo(invoke: Invoke) {
        invoke.resolve(JSObject().apply {
            put("sdk", Build.VERSION.SDK_INT)
            put("model", "${Build.MANUFACTURER} ${Build.MODEL}")
        })
    }

    // ---- Location and heading ---------------------------------------------------------

    private var locationManager: LocationManager? = null
    private var sensorManager: SensorManager? = null
    private var lastFix: Location? = null
    private var tracking = false
    private var lastHeadingSent = -999.0
    private var lastHeadingAt = 0L
    private val rotation = FloatArray(9)
    private val remapped = FloatArray(9)
    private val orientation = FloatArray(3)

    private fun hasLocationPermission(): Boolean =
        ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(activity, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun fixObject(l: Location): JSObject = JSObject().apply {
        put("lat", l.latitude)
        put("lon", l.longitude)
        put("accuracy", if (l.hasAccuracy()) l.accuracy.toDouble() else 9999.0)
        if (l.hasAltitude()) put("alt", l.altitude)
        if (l.hasSpeed()) put("speed", l.speed.toDouble())
        put("time", l.time)
        put("provider", l.provider ?: "")
    }

    private val locationListener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            lastFix = location
            trigger("location", fixObject(location))
        }

        // Implemented explicitly: before Android 11 these were abstract.
        @Deprecated("Deprecated in Android")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
        override fun onProviderEnabled(provider: String) = sendProviders()
        override fun onProviderDisabled(provider: String) = sendProviders()
    }

    private fun providers(): JSObject {
        val lm = locationManager
        return JSObject().apply {
            put("gps", lm?.isProviderEnabled(LocationManager.GPS_PROVIDER) == true)
            put("network", lm?.isProviderEnabled(LocationManager.NETWORK_PROVIDER) == true)
        }
    }

    private fun sendProviders() = trigger("providers", providers())

    private val sensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            SensorManager.getRotationMatrixFromVector(rotation, event.values)
            // Phone held upright, camera looking out of the back: measure where that
            // direction (the device's -Z axis) points, not the top edge.
            SensorManager.remapCoordinateSystem(rotation, SensorManager.AXIS_X, SensorManager.AXIS_Z, remapped)
            SensorManager.getOrientation(remapped, orientation)
            var deg = Math.toDegrees(orientation[0].toDouble())
            lastFix?.let {
                deg += GeomagneticField(
                    it.latitude.toFloat(), it.longitude.toFloat(), it.altitude.toFloat(), System.currentTimeMillis()
                ).declination
            }
            deg = ((deg % 360) + 360) % 360
            val now = System.currentTimeMillis()
            val diff = Math.abs(((deg - lastHeadingSent + 540) % 360) - 180)
            if (now - lastHeadingAt >= 200 && diff >= 1.0) {
                lastHeadingAt = now
                lastHeadingSent = deg
                trigger("heading", JSObject().apply {
                    put("deg", deg)
                    put("trueNorth", lastFix != null)
                })
            }
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
            trigger("compassAccuracy", JSObject().apply { put("level", accuracy) })
        }
    }

    /** Registers for GPS + network fixes and the heading sensor (main thread). */
    private fun startUpdates(): JSObject {
        val lm = activity.getSystemService(Context.LOCATION_SERVICE) as LocationManager
        locationManager = lm
        lm.removeUpdates(locationListener)
        var started = false
        for (p in listOf(LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)) {
            if (lm.allProviders.contains(p)) {
                try {
                    lm.requestLocationUpdates(p, 1000L, 0f, locationListener, Looper.getMainLooper())
                    started = true
                } catch (_: Exception) {
                }
                try {
                    lm.getLastKnownLocation(p)?.let { l ->
                        if (lastFix == null || l.time > lastFix!!.time) lastFix = l
                    }
                } catch (_: SecurityException) {
                }
            }
        }
        val sm = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
        sensorManager = sm
        sm.unregisterListener(sensorListener)
        val rv = sm.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
            ?: sm.getDefaultSensor(Sensor.TYPE_GEOMAGNETIC_ROTATION_VECTOR)
        if (rv != null) sm.registerListener(sensorListener, rv, SensorManager.SENSOR_DELAY_UI)
        return providers().apply {
            put("started", started)
            put("compass", rv != null)
        }
    }

    private fun stopUpdates() {
        locationManager?.removeUpdates(locationListener)
        sensorManager?.unregisterListener(sensorListener)
    }

    @Command
    fun locationStart(invoke: Invoke) {
        activity.runOnUiThread {
            if (!hasLocationPermission()) {
                invoke.reject("permission")
                return@runOnUiThread
            }
            try {
                val result = startUpdates()
                tracking = true
                lastFix?.let { trigger("location", fixObject(it).apply { put("stale", true) }) }
                invoke.resolve(result)
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not start location")
            }
        }
    }

    @Command
    fun locationStop(invoke: Invoke) {
        activity.runOnUiThread {
            tracking = false
            stopUpdates()
            invoke.resolve()
        }
    }

    private fun addressObject(a: Address): JSObject = JSObject().apply {
        val line = if (a.maxAddressLineIndex >= 0) a.getAddressLine(0) else null
        val parts = listOfNotNull(
            a.featureName?.takeIf { it != a.thoroughfare && it != a.subThoroughfare },
            listOfNotNull(a.subThoroughfare, a.thoroughfare).joinToString(" ").ifBlank { null },
            a.subLocality, a.locality, a.adminArea, a.postalCode
        ).distinct()
        put("line", line ?: parts.joinToString(", "))
        put("short", parts.joinToString(", "))
        put("country", a.countryName ?: "")
        put("locality", a.locality ?: a.subAdminArea ?: "")
    }

    /** Address of a point, using the phone's built-in geocoder (needs a connection). */
    @Command
    fun geocode(invoke: Invoke) {
        val args = invoke.parseArgs(GeocodeArgs::class.java)
        if (!Geocoder.isPresent()) {
            invoke.reject("This phone has no address lookup")
            return
        }
        val geocoder = Geocoder(activity, Locale.getDefault())
        if (Build.VERSION.SDK_INT >= 33) {
            geocoder.getFromLocation(args.lat, args.lon, 1, object : Geocoder.GeocodeListener {
                override fun onGeocode(addresses: MutableList<Address>) {
                    val a = addresses.firstOrNull()
                    if (a == null) invoke.reject("No address here") else invoke.resolve(addressObject(a))
                }

                override fun onError(errorMessage: String?) {
                    invoke.reject(errorMessage ?: "Address lookup failed")
                }
            })
        } else {
            Thread {
                try {
                    @Suppress("DEPRECATION")
                    val a = geocoder.getFromLocation(args.lat, args.lon, 1)?.firstOrNull()
                    if (a == null) invoke.reject("No address here") else invoke.resolve(addressObject(a))
                } catch (e: IOException) {
                    invoke.reject(e.message ?: "Address lookup failed")
                }
            }.start()
        }
    }

    // ---- Gallery, sharing, maps ---------------------------------------------------------

    /** Copies a JPEG into the gallery under DCIM/<album>; returns its content URI. */
    @Command
    fun saveToGallery(invoke: Invoke) {
        val args = invoke.parseArgs(GalleryArgs::class.java)
        Thread {
            try {
                val src = File(args.path)
                val resolver = activity.contentResolver
                val name = args.name.ifBlank { src.name }
                val taken = if (args.takenMs > 0) args.takenMs else System.currentTimeMillis()
                val uri: Uri
                if (Build.VERSION.SDK_INT >= 29) {
                    val values = ContentValues().apply {
                        put(MediaStore.Images.Media.DISPLAY_NAME, name)
                        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                        put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_DCIM}/${args.album}")
                        put(MediaStore.Images.Media.DATE_TAKEN, taken)
                        put(MediaStore.Images.Media.IS_PENDING, 1)
                    }
                    val collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                    uri = resolver.insert(collection, values) ?: throw IOException("The gallery refused the photo")
                    try {
                        resolver.openOutputStream(uri)?.use { out -> src.inputStream().use { it.copyTo(out) } }
                            ?: throw IOException("Could not write to the gallery")
                    } catch (e: Exception) {
                        resolver.delete(uri, null, null)
                        throw e
                    }
                    values.clear()
                    values.put(MediaStore.Images.Media.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                } else {
                    if (ContextCompat.checkSelfPermission(activity, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
                        invoke.reject("storage")
                        return@Thread
                    }
                    @Suppress("DEPRECATION")
                    val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DCIM), args.album)
                    dir.mkdirs()
                    var dest = File(dir, name)
                    var n = 1
                    while (dest.exists()) {
                        dest = File(dir, name.substringBeforeLast('.') + "_" + n++ + ".jpg")
                    }
                    src.copyTo(dest)
                    val values = ContentValues().apply {
                        @Suppress("DEPRECATION")
                        put(MediaStore.Images.Media.DATA, dest.absolutePath)
                        put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg")
                        put(MediaStore.Images.Media.DATE_TAKEN, taken)
                    }
                    uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: Uri.fromFile(dest)
                    MediaScannerConnection.scanFile(activity, arrayOf(dest.absolutePath), arrayOf("image/jpeg"), null)
                }
                invoke.resolve(JSObject().apply { put("uri", uri.toString()) })
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not save to the gallery")
            }
        }.start()
    }

    /** Opens the share sheet for files in the app's cache folder and/or gallery URIs. */
    @Command
    fun shareFiles(invoke: Invoke) {
        val args = invoke.parseArgs(ShareArgs::class.java)
        activity.runOnUiThread {
            try {
                val list = ArrayList<Uri>()
                val authority = activity.packageName + ".fileprovider"
                for (p in args.paths) list.add(FileProvider.getUriForFile(activity, authority, File(p)))
                for (u in args.uris) list.add(Uri.parse(u))
                if (list.isEmpty()) {
                    invoke.reject("Nothing to share")
                    return@runOnUiThread
                }
                val intent = if (list.size == 1) {
                    Intent(Intent.ACTION_SEND).apply { putExtra(Intent.EXTRA_STREAM, list[0]) }
                } else {
                    Intent(Intent.ACTION_SEND_MULTIPLE).apply { putParcelableArrayListExtra(Intent.EXTRA_STREAM, list) }
                }
                intent.type = args.mime
                val clip = ClipData.newUri(activity.contentResolver, "files", list[0])
                list.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
                intent.clipData = clip
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                activity.startActivity(Intent.createChooser(intent, args.title.ifBlank { null }))
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not share")
            }
        }
    }

    @Command
    fun openMaps(invoke: Invoke) {
        val args = invoke.parseArgs(MapsArgs::class.java)
        activity.runOnUiThread {
            val q = "${args.lat},${args.lon}"
            val label = if (args.label.isBlank()) "" else "(${Uri.encode(args.label)})"
            val geo = Intent(Intent.ACTION_VIEW, Uri.parse("geo:$q?q=$q$label"))
            try {
                activity.startActivity(geo)
            } catch (_: Exception) {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/search/?api=1&query=$q")))
                } catch (e: Exception) {
                    invoke.reject("No maps app")
                    return@runOnUiThread
                }
            }
            invoke.resolve()
        }
    }

    /** "app": this app's settings page (permissions); "location": the phone's location switch. */
    @Command
    fun openSettings(invoke: Invoke) {
        val args = invoke.parseArgs(SettingsArgs::class.java)
        activity.runOnUiThread {
            val intent = if (args.which == "location") {
                Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS)
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", activity.packageName, null))
            }
            try {
                activity.startActivity(intent)
                invoke.resolve()
            } catch (e: Exception) {
                invoke.reject(e.message ?: "Could not open settings")
            }
        }
    }

    override fun onPause() {
        adView?.pause()
        // No GPS or compass while the app is in the background.
        if (tracking) stopUpdates()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        if (bannerBox?.visibility == View.VISIBLE) adView?.resume()
        if (tracking && hasLocationPermission()) {
            runCatching { startUpdates() }
            sendProviders()
        }
    }

    override fun onDestroy() {
        adView?.destroy()
        stopUpdates()
        super.onDestroy()
    }
}
