#!/usr/bin/env bash
set -euo pipefail
version=$(node -p "require('./package.json').version")
base="$PWD/release/SixteenCloud.Setup.$version"
work=$(mktemp -d)
mkdir -p "$work/sixteencloud"
cp -a release/linux-unpacked "$work/sixteencloud/app"
cp assets/icons/icon-512.png "$work/sixteencloud/icon.png"
cp LICENSE packaging/templates/linux/sixteencloud.desktop "$work/sixteencloud/"
tar -C "$work" -czf "$base.linux-x64.tar.gz" sixteencloud
node scripts/distribution.mjs rpm release "$work"
rpmbuild -bb --define "_topdir $work" --define "_sourcedir $PWD/release" "$work/rpm/sixteencloud.spec"
cp "$work"/RPMS/x86_64/sixteencloud-*.rpm "$base.rpm"
test "$(rpm -qp --queryformat '%{VERSION}' "$base.rpm")" = "$version"
rpm -qpl "$base.rpm" | grep -Fx /opt/SixteenCloud/sixteencloud
