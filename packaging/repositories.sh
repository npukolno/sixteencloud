#!/usr/bin/env bash
# Run on Linux with a dedicated signing key already available to gpg-agent.
set -euo pipefail
key=${SIGNING_FINGERPRINT:?Set SIGNING_FINGERPRINT to the full GPG key fingerprint}
[[ $key =~ ^[[:xdigit:]]{40}$ ]]
assets=$(realpath "${1:-release}")
version=$(node -p "require('./package.json').version")
base="SixteenCloud.Setup.$version"
dest=${2:-release/repositories}
mkdir -p "$(dirname "$dest")"
mkdir "$dest"
dest=$(realpath "$dest")
for ext in rpm deb; do
  (cd "$assets" && awk -v file="$base.$ext" '$2 == file {print $1 "  " file}' SHA256SUMS | sha256sum --check --strict)
done
test "$(dpkg-deb -f "$assets/$base.deb" Package)" = sixteencloud
test "$(dpkg-deb -f "$assets/$base.deb" Architecture)" = amd64
test "$(dpkg-deb -f "$assets/$base.deb" Version)" = "$version"
test "$(rpm -qp --queryformat '%{NAME}-%{VERSION}.%{ARCH}' "$assets/$base.rpm")" = "sixteencloud-$version.x86_64"
gpg --armor --export "$key" > "$dest/sixteencloud.asc"
test -s "$dest/sixteencloud.asc"
mkdir -p "$dest/apt/pool/main" "$dest/rpm/x86_64"
cd "$dest/apt"
cp "$assets/$base.deb" pool/main/
index=dists/stable/main/binary-amd64
mkdir -p "$index"
apt-ftparchive packages pool > "$index/Packages"
gzip -n -c "$index/Packages" > "$index/Packages.gz"
apt-ftparchive -o APT::FTPArchive::Release::Origin=SixteenCloud \
  -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Components=main -o APT::FTPArchive::Release::Architectures=amd64 \
  release dists/stable > "$dest/Release"
mv "$dest/Release" dists/stable/
gpg --local-user "$key" --clearsign -o dists/stable/InRelease dists/stable/Release
gpg --local-user "$key" --armor --detach-sign -o dists/stable/Release.gpg dists/stable/Release
gpg --verify dists/stable/InRelease
cd "$dest/rpm/x86_64"
cp "$assets/$base.rpm" .
rpmsign --define "_gpg_name $key" --define "__gpg $(command -v gpg)" --addsign "$base.rpm"
db=$(mktemp -d)
rpm --dbpath "$db" --import "$dest/sixteencloud.asc"
rpm --dbpath "$db" -Kv "$base.rpm" | grep -i 'signature.*: OK'
createrepo_c .
gpg --local-user "$key" --armor --detach-sign repodata/repomd.xml
gpg --verify repodata/repomd.xml.asc repodata/repomd.xml
