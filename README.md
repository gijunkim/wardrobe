<p align="center">
  <img src="docs/assets/wardrobe-icon.png" alt="Wardrobe app icon" width="108" height="108">
</p>

<h1 align="center">Wardrobe</h1>

<p align="center">
  <strong>Private, local-first closet and virtual try-on studio.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node-22%2B-141413?style=flat-square&logo=nodedotjs&logoColor=F6F4EF" alt="Node 22+">
  <img src="https://img.shields.io/badge/React-19-141413?style=flat-square&logo=react&logoColor=F6F4EF" alt="React 19">
  <img src="https://img.shields.io/badge/Storage-AES--256--GCM-141413?style=flat-square&logo=apple&logoColor=F6F4EF" alt="AES-256-GCM encrypted storage">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-141413?style=flat-square" alt="MIT License"></a>
</p>

<p align="center">
  <a href="#try-the-demo">Try the demo</a> ·
  <a href="#studio-closet-and-outfits">Product tour</a> ·
  <a href="#setup-and-configuration">Setup</a> ·
  <a href="#storage-privacy-and-recovery">Privacy and recovery</a> ·
  <a href="#credits">Credits</a>
</p>

<br>

<p align="center">
  <img src="docs/assets/studio-preview.png" alt="Wardrobe Studio showing garment rack, selected outfit pieces, preset lighting modes, and virtual try-on preview" width="900">
</p>

<p align="center">
  <em>Studio view in offline demo mode: filter garments by category, mix up to five layers, compare against the base photo, and browse recent takes.</em>
</p>

---

Wardrobe is an independent adaptation inspired by [tandpfun/wardrobe](https://github.com/tandpfun/wardrobe) by **Thijs Simonian**, originally released under the MIT License. This version builds on that foundation with AES-256-GCM encrypted local storage backed by macOS Keychain, multi-photo fitting, ephemeral online product try-ons, batch garment cutout extraction, and a redesigned Studio and Lookbook interface.

## Try the demo

Requires Node.js 22.12 or newer. The demo runs completely offline with synthetic lookbook photos and an in-memory catalog on `http://127.0.0.1:5198`. No macOS Keychain entry, local data directory, or Codex login is touched.

```sh
git clone https://github.com/gijunkim/wardrobe.git
cd wardrobe
npm ci
npm run demo
```

Browse **Studio**, switch between cached **Studio** and **Street** looks in **Recent Looks**, toggle **Compare Base**, filter the **Closet**, or create and edit **Outfits** in memory. Reloading resets the demo state cleanly.

## Studio, Closet, and Outfits

### Studio and Try Online

- **Multi-photo fitting:** Pick or upload a base model photo with an optional label. Switching models preserves the current outfit and displays any matching cached try-on shot.
- **Layered styling:** Select up to five pieces, one per category (`Tops`, `Layers`, `Bottoms`, `Shoes`, `Accessories`). Use **Shuffle look** to pull a combination from your Closet, pick a `Studio`, `Street`, or `Editorial` lighting preset, add an optional styling note (up to 160 characters), and run **Try on** or **New take**.
- **Try online:** Paste a public HTTPS product link, drop an image, or paste directly from the clipboard to test items before buying. Temporary pieces stay isolated in an ephemeral, header-authenticated session outside your catalog until you click **Save to Closet**.

### Closet and Lookbook Outfits

<p align="center">
  <img src="docs/assets/outfits-preview.png" alt="Wardrobe Outfits lookbook showing saved outfit spreads with styled try-on photos paired with garment collages" width="900">
</p>

- **Batch garment extraction:** Upload one to six outfit photos in **Add pieces**, extract clean individual garment cutouts, rename or categorize items as they appear, and commit selected pieces together with their source photos.
- **Closet search:** Filter by category, name, tag, hex swatch, or color family; archive pieces or edit ownership status without losing historical outfit links.
- **Outfits lookbook:** Store combinations of up to twelve pieces independently of renders, pairing styled shots with automatic garment collages.

## Setup and configuration

### Running locally with encrypted storage

Persistent mode binds strictly to loopback (`127.0.0.1:5187`), stores encrypted assets outside the repository, and uses a local Codex CLI session for optional AI garment extraction and virtual try-ons (no separate image API key required).

```sh
npm ci
npm run build
npm run preview
```

All personal data, encryption keys, logs, and optional service files stay outside Git:

| Variable | Default | Purpose |
| --- | --- | --- |
| `WARDROBE_DATA_DIR` | `~/Library/Application Support/Wardrobe` (macOS)<br>`~/.local/share/wardrobe` (other) | Private encrypted catalog and media directory (keep outside checkout and web root). |
| `WARDROBE_KEYCHAIN_SERVICE` | `dev.wardrobe.local` | macOS Keychain service identifier (`[A-Za-z0-9][A-Za-z0-9._-]{0,127}`). |
| `WARDROBE_KEYCHAIN_ACCOUNT` | `default` | macOS Keychain account identifier. Always pair an existing data directory with its original Keychain identity. |
| `WARDROBE_CODEX_BIN` | `~/.local/bin/codex` | Path to the local Codex CLI used by the background generation worker. |
| `WARDROBE_REMOTE_ACCESS` | unset (loopback only) | Set to `1` only behind an authenticated private proxy (such as Tailscale Serve) with an exact origin in `$WARDROBE_DATA_DIR/remote-access.json`. |

For background macOS hosting, copy and customize [launchd/wardrobe-web.plist.example](launchd/wardrobe-web.plist.example) outside the repository and keep logs outside the web root.

## Storage, privacy, and recovery

- **Authenticated encryption:** The catalog and stored photos use AES-256-GCM with random nonces and a 256-bit key stored in macOS Keychain. Content-addressed encrypted assets are treated as immutable and authenticated before reuse.
- **Crash-safe revisions:** Writes use optimistic revisions, an exclusive service lock, a directory lock with owner metadata, atomic replacement, and an encrypted `catalog.previous.enc` copy. Permanent garment deletion backs up affected encrypted data before pruning references.
- **External AI generation:** When you trigger **Try on**, **Extract pieces**, or **Try online** identification, the local worker launches an ephemeral read-only Codex session with only the required reference images and styling note. Temporary input files are owner-only and cleaned up after each step.
- **Session privacy:** Online try-on and extraction sessions encrypt staged files with an ephemeral in-memory process key, authenticate via `X-Session-Token` headers (never URL query strings), expire after two hours, and clear on server initialization.

### Maintenance CLI

Run maintenance commands against the configured `WARDROBE_DATA_DIR` only while no live server is writing:

```sh
node scripts/wardrobe-cli.mjs status
node scripts/wardrobe-cli.mjs verify
node scripts/wardrobe-cli.mjs recover-missing
node scripts/wardrobe-cli.mjs restore-previous <EXPECTED_CURRENT_REVISION>
```

- `status` reports revision and item counts; `verify` authenticates both catalog revisions and verifies all referenced encrypted media.
- `recover-missing` safely restores a missing primary `catalog.enc` from a verified `catalog.previous.enc` without overwriting the surviving backup.
- `import-sources`, `add-item`, `replace-image`, `add-model`, `set-model`, and `migrate-v4` support scripted catalog maintenance.

## Model and session APIs

- Same-origin writes accept JSON or binary PNG, JPEG, or WebP bodies (limited to 30 MiB and 50 million pixels).
- Upload models to `POST /api/models` with an optional percent-encoded `X-Model-Label` header (`activate=false` keeps the current selection).
- Online try-on sessions start at `POST /api/temporary/session` and authenticate subsequent requests to `/api/temporary/images`, `/api/temporary/links`, `/api/temporary/try-ons`, and `/api/temporary/state` with `X-Session-Token`.
- Extraction sessions start at `POST /api/extractions` and authenticate `/api/extractions/current/photos`, `/run`, `/commit`, and asset fetches via `X-Session-Token`.

## Development and verification

```sh
npm test
npm run build
plutil -lint launchd/wardrobe-web.plist.example
```

The test suite runs with isolated synthetic fixtures and verifies encryption, recovery safety, SSRF defenses, session header auth, offline demo isolation, and clean build output.

## Credits

Inspired by and adapted from [tandpfun/wardrobe](https://github.com/tandpfun/wardrobe) by **Thijs Simonian**, released under the [MIT License](LICENSE).
