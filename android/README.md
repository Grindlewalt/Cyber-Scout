# Cyber-Scout for Android

A small app that shows **your team's server** full screen. Pages, sign-in, saved copies and waiting changes all come from the
server's web app, so there is nothing to update when the server changes. It has no accounts, no analytics and talks to nobody
else.

You may not need it: the web app itself can be put on the home screen (Chrome: menu, **Add to Home screen**; iPhone: Safari,
Share, **Add to Home Screen**). Both do the same, except that this app can't save files or print.

## Install

`cyberscout-android.apk`, for Android 8 or newer, from `http://<your server>:7560/downloads/cyberscout-android.apk` if it was put
there (`cyber-scout clients <folder with the APK>`), or from the `android` workflow. Open it on the phone and allow installing
from that app. It is signed with a debug key, so Play Protect may warn. An update must be signed with the same key, otherwise
remove the old app first.

## Use

* **First start:** type the server's address (`scout.example.org` or `192.168.1.20:7560`), **Test connection**, **Open**. After
  that it opens straight into the web app.
* **Back** goes back in the web app. Pull down at the top to reload. Links to other sites open in the browser.
* **Another server:** hold the app's icon, **Change server**, or the button on the page that says it couldn't load.

**Use the https address if there is one.** Saved copies for a dead network only work on https
([docs/guide/deploy.md](../docs/guide/deploy.md)). Plain http is allowed only to private networks: 10.x, 172.16 to 172.31,
192.168.x, 100.64 to 100.127 (Tailscale), the phone itself, `.local` names, and names that lead only to such addresses. The app
checks every request (`ServerAddress.cleartextAllowed`).

## Build

JDK 17 or newer and the Android SDK (platform 37), or open `android/` in Android Studio.

```bash
cd android
./gradlew testDebugUnitTest lintDebug
./gradlew assembleDebug                      # app/build/outputs/apk/debug/app-debug.apk, installable
./gradlew assembleRelease                    # app/build/outputs/apk/release/app-release-unsigned.apk

python3 tools/mock_server.py 8765 &          # a stand-in server
./gradlew connectedDebugAndroidTest          # on an emulator
```

To sign a release, make a keystore once with `keytool`, then `zipalign` and `apksigner sign --ks cyberscout.jks`. Keep it safe:
every later version needs the same one. `.github/workflows/android.yml` runs the tests, builds both files and tries the app on
emulators (API 30 and 34).

## Code

In `app/src/main/java/`, Kotlin, Android 8 (SDK 26) and up:

| | |
|---|---|
| `ServerAddress.kt` | what counts as an address, the same rules as in `web/sync.js`; where plain http may go |
| `ConnectionTest.kt` | asks `/app/v1/info` and puts errors in words |
| `SetupActivity.kt` | the first screen |
| `MainActivity.kt` | the web view: back, reload, full-screen video, links, files |
| `Insets.kt` | room for the camera cut-out and the system bars |
