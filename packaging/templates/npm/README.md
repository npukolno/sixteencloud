# SixteenCloud

Run `npx sixteencloud` on x64 Windows, Linux or macOS with Node.js 22+.
The CLI verifies the release against a pinned SHA256 before starting the Windows installer,
running the Linux AppImage or opening the macOS ZIP. On macOS move the extracted app
to Applications. The desktop builds are unsigned. Downloads are kept in a new temporary
folder on each run. Use `--download-only` to print the verified path without launching.
