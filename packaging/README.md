# SixteenCloud distribution

Run commands from the repository root. Targets are x64. All names below are proposed
until the relevant registry accepts them. The AUR files in packaging/aur track the published release.

## Before tagging

Run the **Distribution preview** workflow manually against the candidate commit once the workflow
is on the default branch. Manual runs never create a GitHub release. They build and
smoke-test the three platforms, build the RPM, check generated metadata and exercise
APT and RPM signing with an ephemeral CI key. Never distribute that key or its test output.
Inspect the `distribution` workflow artifact and the three platform artifacts.

To regenerate locally, place all three sets of files in one directory and run
`npm run distribution -- all release`. Outputs go to `release/distribution`.
Use a fresh output directory when changing versions. Single-channel examples follow.

```sh
node scripts/distribution.mjs winget release release/distribution
winget validate --manifest release/distribution/winget
node scripts/distribution.mjs flatpak release release/distribution
```

The Linux build requires Ubuntu x86_64, rpm, tar and the normal Linux build dependencies.
Run `npm run package:linux` then `bash packaging/build-rpm.sh`. Keep the original tarball.
It supplies the Electron app, desktop file, icon and license for Snap, Flatpak and RPM.
The Windows NSIS package has the same update behavior whether installed directly or
by WinGet. Linux packages use system updates. Only standalone AppImages self-update.

## Release and submissions

The normal tag workflow publishes the existing installers and update metadata only.
The winter release does not publish the RPM, Linux tarball or SHA256SUMS. The preview
builds separate artifacts for testing. Never submit their hashes for a release.
Before enabling distribution for a future version, publish the required Linux assets
and SHA256SUMS computed from the exact public files. The submission and signing
scripts below require those checksums.

For WinGet, Homebrew and npm, use Bash with Node 22+, gh, git and sha256sum from the
matching release checkout. The following commands only download and verify the required
assets and print a temporary output directory. Check the generated files first.

```sh
bash packaging/submit.sh winget
bash packaging/submit.sh homebrew
bash packaging/submit.sh npm
```

Append `--submit` to one command to perform its external action. Configure GitHub CLI and
Git HTTPS credentials first. PRs use a new branch and never force-push.

- **WinGet** — validate the generated directory on Windows. Test silent install and uninstall
  in a clean user profile. Set `WINGET_FORK=your-login/winget-pkgs` to an existing fork.
  Submission opens a PR against microsoft/winget-pkgs.
- **Homebrew** — initialize the proposed npukolno/homebrew-tap repository with a default
  branch. Test the cask on an Intel Mac before opening a PR. The application is unsigned.
- **npm** — verify name ownership and log in. Submission runs npm publish on the standalone
  CLI only. Test `node cli.mjs --download-only` from its generated directory first.
- **Flatpak** — from the generated flatpak directory run
  `flatpak-builder --user --install --install-deps-from=flathub build me.ocb2016.SixteenCloud.yml`
  then `flatpak run me.ocb2016.SixteenCloud`. Check AppStream metadata, content ratings,
  domain ownership, runtime support and sandbox permissions before submitting to Flathub.
- **Snap** — from the generated snap directory run `snapcraft pack` on amd64 with LXD.
  Check the browser-support sandbox interface and store review requirements. Register the
  name and test the signed candidate in an edge channel before stable promotion.
- **Nix** — from the generated nix directory run
  `nix-build -E 'with import <nixpkgs> {}; callPackage ./package.nix {}'`.
  Test `result/bin/sixteencloud` and desktop integration. Add a maintainer and follow
  Nixpkgs review conventions before proposing an upstream package.
- **Fedora** — test the RPM in a clean Fedora VM. For COPR, check project eligibility,
  including bundled FFmpeg codecs and redistribution terms. If eligible, use the generated
  spec with the matching tarball in the RPM SOURCES directory to build an SRPM with
  `rpmbuild -bs sixteencloud.spec`, then submit it to an x86_64 COPR project.

For each sandbox test sign-in, playback, the file chooser, downloads, media keys,
tray integration, Discord presence and the sixteencloud URL scheme. Record limitations
before submission. A successful manifest parse does not exercise these integrations.

## Signed APT and RPM repositories

On a Linux signing host install apt-utils, rpm (including rpmsign), createrepo-c,
GnuPG and Node.js. Keep the private key outside the repository. Use an existing signing
key available to gpg-agent. Place the published .deb, .rpm and SHA256SUMS in release/.

```sh
export SIGNING_FINGERPRINT=YOUR_FULL_40_HEX_DIGIT_FINGERPRINT
bash packaging/repositories.sh release release/repositories
```

The destination must be new. Verify the exported public fingerprint independently.
The script signs a copy of the RPM before indexing it, so its digest will differ from
the GitHub release. It verifies the signatures and prepares a single-version snapshot.
Host the tree over HTTPS at a location you control. Keep the prior snapshot available
for rollback and retain old package URLs while clients refresh their indexes.
No DNS or hosting changes are made by these scripts.

For APT use the hosted apt/ path with suite stable and component main. Scope trust via
Signed-By pointing at the verified sixteencloud.asc file. For DNF use the hosted
rpm/x86_64/ path with gpgcheck=1, repo_gpgcheck=1 and gpgkey pointing at that public key.
Test install and upgrade from both repositories before announcing them.
