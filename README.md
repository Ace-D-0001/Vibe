# VIBE — **V**IBE **I**ntegrates **B**DIX **E**ffortlessly

Discover, mount, and stream your ISP's BDIX/FTP media servers (Sam Online, DhakaFlix, FTPBD, Circle FTP) and cloud drives (Google Drive, OneDrive, Dropbox, S3, SFTP, WebDAV) directly inside **Windows File Explorer's Navigation Pane** — with built-in streaming optimization and an in-app VLC/MPV video picker.

![VIBE Dashboard](docs/images/dashboard.png)

---

## Features

- **⚡ One-Click FTP Discovery:** Automatically scans your ISP network for reachable **Sam Online (DhakaFlix)**, **FTPBD**, **Circle FTP**, **ICC FTP**, and **Discovery FTP** categories — and mounts them in one click.
- **📂 Windows File Explorer Navigation Pane:** Automatically pins a **VIBE** node in File Explorer's left sidebar (just like OneDrive & Google Drive — no administrator privileges needed). Expand **VIBE** to access and stream all mounted drives.
- **🎬 In-App Video Picker & Streaming Preset:** Automatically tunes HTTP/BDIX mounts for fast 1080p/4K seeking (32MB read chunks, 64MB buffer), shows live **`⚡ MB/s`** stream speed, and lets you browse & launch any exact video in **VLC / MPV** via **`▶ Play`**.
- **🔐 Per-Remote SSL Bypass:** Easily mount self-signed or expired HTTPS servers (like `server4.ftpbd.net`) with a per-remote **Ignore SSL Certificate Errors** toggle (`--no-check-certificate`).
- **🩺 One-Click Connection Test & Live Logs:** Verify any remote before mounting with actionable SSL/auth diagnostics, and view/copy live rclone logs inside the app.
- **🔄 Watch & Sync Mode:** Optional Chokidar-powered folder watching for two-way cloud synchronization.

---

## Quick Start

### 1. Launch VIBE
```powershell
cd d:\Rclone\rclone-manager-desktop
npm start
```
The **VIBE Dashboard** opens automatically. Closing the window minimizes VIBE to the Windows System Tray — click the tray icon anytime to restore it.

> **First-time mounting?** VIBE includes a bundled **WinFsp** driver installer. If WinFsp isn't installed yet, go to **Settings → WinFsp Driver Integration** and click **Launch WinFsp Installer**.

---

### 2. Stream BDIX / HTTP Servers in One Click (Sam Online, FTPBD, Circle FTP)

1. Click **⚡ One-Click FTP** on the top right of the Dashboard.
2. VIBE probes popular BDIX servers and groups reachable categories by provider (**Sam Online / DhakaFlix**, **FTPBD**, **Circle FTP**, **Other BDIX**).
3. Use the **Filter categories** box (e.g. `1080p`, `Hindi`, `Anime`, `Series`) or paste any custom ISP URL into **Probe URL**.
4. Click **Mount** on any category — or click **Mount All** to mount an entire provider at once.

![One-Click FTP Discovery](docs/images/one-click-ftp.png)

---

### 3. Access Mounted Drives in Windows File Explorer

Every mounted drive automatically appears inside **VIBE** in the **Navigation Pane** (left sidebar) of Windows File Explorer:

![Windows File Explorer Navigation Pane](docs/images/navigation-pane.svg)

- You can also click **▶ Play** on any mounted card to browse folders and launch any movie/episode directly in VLC or MPV, or click **Open VIBE Folder** on the Dashboard toolbar.
- Want to toggle the sidebar entry or also pin individual drives to **Quick Access**? Open **Settings** and toggle **Show VIBE in File Explorer Navigation Pane**.

---

### 4. Add Google Drive, SFTP, WebDAV, or Custom HTTP Remotes

1. Click **+ Add Remote** on the Dashboard.
2. Enter a **Remote Name** (letters, numbers, dashes, or underscores — no spaces).
3. Pick a provider card (or click **Other / Custom** and search from 50+ rclone backends like `http`, `smb`, `b2`, `local`).
4. For HTTPS servers with expired/self-signed certificates, enable **Ignore SSL Certificate Errors**.
5. Click **Save Configuration**, then click **Test** on the card to confirm connectivity before mounting.

![Add Remote Configuration Editor](docs/images/add-remote.png)

---

### 5. Customize Paths & Settings

Open the **Settings** tab to:
- Pick your `rclone.conf` file or **Base Mount Path** using the **Browse...** buttons.
- Enable/disable **Show VIBE in File Explorer Navigation Pane**, **Pin Mounted Drives to Quick Access**, and **Streaming-Optimized Mount Preset**.
- Enable **Run at System Startup** (starts silently in the System Tray).

![VIBE System Settings](docs/images/settings.png)

---

## Troubleshooting

| Issue | Solution |
| :--- | :--- |
| **SSL / x509 certificate error** | Click **Edit** on the remote, enable **Ignore SSL Certificate Errors**, save, and click **Test**. |
| **BDIX server shows Offline** | Make sure any VPN is turned off. BDIX servers depend on your ISP's local peering — use **Probe URL** in **One-Click FTP** to test your ISP's local link. |
| **Mounted folder is empty** | Click **Logs** on the remote card to see the exact rclone output, and click **Test** to check if the URL is a valid directory listing. |
| **WinFsp Missing** | Open **Settings → WinFsp Driver Integration** and click **Launch WinFsp Installer**. |

---

## Development & Testing

```powershell
# Run automated Electron integration tests
npm test

# Re-capture documentation screenshots
npx electron . --capture-docs
```
