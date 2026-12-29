# Agent Approval Widget

See what your coding agent is doing, and approve or deny its requests, from a small window that stays on top of your screen or from your Android phone.

It works with the [Kiro IDE](https://kiro.dev). Other agents are not supported yet.

<img src="docs/approval.png" width="360" alt="The widget showing a command Kiro wants to run, with Deny and Approve buttons">

This is an unofficial project. It is not made or endorsed by Amazon Web Services or the Kiro team.

## Download

Get the Windows installer and the Android app from the [Releases page](https://github.com/muhammadamir786/agent-approval-widget/releases). These are early test versions.

- **Windows:** the installer is not code-signed, so Windows may warn about an unknown publisher.
- **Android:** the app is not on Google Play, so Android asks you to allow the install. It needs the widget running on a computer.
- **Mac:** there is no download yet. You can [build it yourself](#develop).

## What works where

| | Status |
|---|---|
| Windows 10 (1803) or later | Works |
| Android 8 or later | Works, used on one phone model so far |
| Mac | The code supports it, but nobody has tried it yet |

You need Kiro 1.4.236 or later.

## Approve from your phone

1. Install the phone app from the [Releases page](https://github.com/muhammadamir786/agent-approval-widget/releases), then choose **Connect a phone** in the widget's menu.
2. Scan the code. Both devices must be on the same Wi-Fi.
3. If both show the same number, confirm on the computer.

If the phone cannot connect, check that Windows Firewall allows Agent Approval Widget on the type of network you are using (Private or Public).

## How it works

- The widget appears when Kiro starts working on a message or needs you, and hides again about 10 seconds after Kiro finishes. You can always open it from its tray icon.
- On start, the widget adds one hook file, `~/.kiro/hooks/agent-approval-widget.json`. Kiro runs it before showing an approval prompt, in every project you trust.
- The hook uses `curl` to ask the widget, on a port only this computer can reach.
- If you do not answer within 59 minutes, or the widget is closed, Kiro shows its normal prompt. No answer never counts as approval.
- Status comes from Kiro's own chat records in `~/.kiro/sessions` and its logs, which are only read. Kiro does not document these files, so an update may break this part.
- Some requests, such as changes to `.git` or Kiro's own settings, can only be answered in Kiro.

## Security

- An approval can only come from the widget window or from a phone you paired.
- Your chats, commands and approvals are never sent to an outside service. They go only to phones you paired.
- Once a day, and when it starts, the widget asks GitHub for the list of versions on this project's Releases page. GitHub sees your IP address, as with any visit, but nothing about you or your work is sent. Turn this off with **Check for new versions** in the menu. It never downloads or installs anything by itself.
- The phone connects straight to the computer over TLS, on port 47616 (TCP, and UDP to find the computer again). It accepts only the certificate whose fingerprint was in the code you scanned.
- The code works once, for five minutes, and you still have to confirm the phone on the computer.
- The computer listens for phones only while one is paired or being paired. Remove a phone under **Phones** in the menu.
- Alerts on the phone show only the project name.
- Programs already running under your user account are trusted. The widget cannot protect you from them.

## Remove it

On Windows, uninstall it as usual. On a Mac, first untick **Answer Kiro approvals here** in the menu, then delete the app. Settings are in `~/.agent-approval-widget`.

## Develop

You need Node.js 24.

    npm ci
    npx install-electron
    npm start
    npm test             # logic, and the hook through the system shell
    npm run smoke        # the real app with made-up Kiro sessions
    npm run dist         # installer for the system you are on

On Windows, build from a short folder path. The installer build fails when the path is too long.

The phone app is built without Gradle. You need JDK 17, the Android SDK (platform 36 and build-tools 36.0.0) and [ZXing core 3.5.3](https://repo1.maven.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar). Set `JAVA_HOME`, `ANDROID_HOME` and `ZXING_JAR` (the path to that file), then:

    node android/build.js
    node android/test/run.js   # its connection code against the real server

The first build creates a signing key in `android/signing`. Keep it private and backed up: Android only installs an update that is signed with the same key.

## Licence

[MIT](LICENSE). The phone app includes ZXing, and the desktop app includes Electron and a few npm packages, each under its own licence.
