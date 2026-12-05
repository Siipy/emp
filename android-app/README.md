# HQ for Android

Packs the HQ dashboard (`admin/app/`) into a real Android app with [Capacitor](https://capacitorjs.com/). Every screen is inside the APK, so it never loads the website; it only fetches your data from Supabase, with your own admin sign-in.

## Getting the app

GitHub builds it for you whenever `admin/app/` changes on `main` (or by hand: **Actions → Build HQ Android app → Run workflow**).

1. On your phone, open **https://github.com/Siipy/emp/releases/latest**.
2. Tap **HQ.apk** to download it, then open it.
3. Android asks to allow installs from your browser the first time: allow it, then tap **Install**.

New builds show up on the same page. Install them the same way and they replace the old one.

## Signing key (once, so updates install over the old app)

Add three repository secrets in **Settings → Secrets and variables → Actions → New repository secret**:

| Name | Value |
| --- | --- |
| `HQ_KEYSTORE_BASE64` | the whole contents of `HQ_KEYSTORE_BASE64.txt` |
| `HQ_KEYSTORE_PASSWORD` | the contents of `HQ_KEYSTORE_PASSWORD.txt` |
| `HQ_KEY_ALIAS` | `hq` |

Keep a copy of the key somewhere safe: an app signed with a different key can't update this one. Without the secrets the workflow still builds, signed with a throwaway debug key, so each update may need the old app uninstalled first.

## Building on your own computer

Needs Node 24, JDK 21 and Android Studio.

```
cd android-app
npm ci
npm run copy-web
npx cap add android        # first time only
npx capacitor-assets generate --android
npx cap sync android
npx cap open android       # then Run in Android Studio
```

`www/` and `android/` are generated and not committed.
