# New Year Prank 2027

Harmless New Year 2027 cybersecurity awareness prank Android app controlled remotely by a Cloudflare Pages dashboard.

- **Control Dashboard:** https://nywish.pages.dev/
- **APK Status Endpoint:** https://nywish.pages.dev/status
- **Dashboard Login:** Username `gaurav` (password configured in `worker/src/index.js`)
- **Downloads:** Grab the latest signed release APK (`app-release.apk`) from the **Releases** tab on GitHub.

## Android App Features (`v1.1`)
- **Innocent First Impression:** Does nothing on install. When opened, displays a festive animated fireworks **Happy New Year 2027** greeting screen with no alarm text or sound.
- **Bundled Siren Audio:** Includes `app/src/main/res/raw/alert_siren.mp3` (protected from R8 shrinking via `app/src/main/res/raw/keep.xml`).
- **Background Foreground Service (`SirenService`):** Keeps looping the siren at max Alarm/Media volume even when the user presses Home, switches apps, or locks the screen, until stopped remotely from the dashboard (or force-stopped/uninstalled via Android Settings).
- **Auto-Resume After Reboot (`BootReceiver`):** Restarts the greeting service on `BOOT_COMPLETED`.
- **Remote Voice Announcement (Text-to-Speech):** Speaks custom text messages out loud using Android's built-in `TextToSpeech` engine (no extra permissions or APK bloat).
- **Device Diagnostics & Ping:** Reports harmless `android.os.Build` info, battery %, charging state, Alarm/Media volume %, and answers 1-second **Ping** checks.
- **Pulsing Alert UI:** Displays a pulsing red alert border and keeps the screen awake only while the alert is actively playing.
- **Custom Launcher Icon:** Festive golden 2027 starburst adaptive icon.
- **Safety:** No Device Admin, no Accessibility Service, no screen lock hijacking, and standard Android foreground notification.

## Dashboard Features (`https://nywish.pages.dev/`)
- **Login Protection:** Signed `HttpOnly`, `SameSite=Strict`, `Secure` session cookie auth + Log out button.
- **Global Controls:** **START ALL**, **STOP ALL**, editable Alert Title/Message, live Phone Preview, and **🔊 Test Sound** browser preview (`/siren.mp3`).
- **Volume & Stream Options:** *Force max volume while active* vs *Max volume once on start*, plus *Use Alarm audio stream* toggle.
- **Voice Announcements (TTS):** Speak any message on all devices or on a single device.
- **Timers (Server-Side):**
  - **Auto-Stop Timer:** Manual, 10s, 20s, 30s, or 60s.
  - **Schedule Trigger:** Countdown to any date/time (with 1-click **Jan 1, 2027 00:00** button).
- **Installed Devices Panel:**
  - Auto-refreshes every 5s with Online/Offline status, Battery %, Volume %, Android version/API, and Pong status.
  - Filters: **All / Online / Playing** + **Clear Offline** cleanup button.
  - Per-device **Play Audio**, **Stop**, **Speak**, **Ping**, **Edit** (nickname + custom title/message), and **Remove** buttons.

## Local Build & Deploy
- **Build release APK:** `gradle assembleRelease --no-daemon` (output: `app/build/outputs/apk/release/app-release.apk`)
- **Build & deploy dashboard:** inject `alert_siren.mp3` base64 into `worker/dist/_worker.js` and deploy via `cf pages deployments create nywish --branch main --manifest "{}" --worker-js worker/dist/_worker.js`.
- **GitHub Actions:** [.github/workflows/build-apk.yml](.github/workflows/build-apk.yml) automatically builds a debug APK on push to `main`.
