%global debug_package %{nil}
%global _build_id_links none
%global __strip /bin/true
%global __requires_exclude_from ^/opt/SixteenCloud/.*$
Name: sixteencloud
Version: @VERSION@
Release: 1%{?dist}
Summary: Unofficial SoundCloud desktop client
License: MIT
URL: https://sixteencloud.ocb2016.me/
Source0: @BASE@.linux-x64.tar.gz
ExclusiveArch: x86_64
Requires: alsa-lib, gtk3, nss, libXScrnSaver, libnotify, libXtst, mesa-libgbm, xdg-utils

%description
SoundCloud desktop client with synced lyrics and an equalizer.

%prep
%setup -q -n sixteencloud

%build

%install
install -d %{buildroot}/opt %{buildroot}%{_bindir}
cp -a app %{buildroot}/opt/SixteenCloud
ln -s /opt/SixteenCloud/sixteencloud %{buildroot}%{_bindir}/sixteencloud
install -Dm644 sixteencloud.desktop %{buildroot}%{_datadir}/applications/sixteencloud.desktop
install -Dm644 icon.png %{buildroot}%{_datadir}/icons/hicolor/512x512/apps/sixteencloud.png

%files
%license LICENSE
/opt/SixteenCloud
%{_bindir}/sixteencloud
%{_datadir}/applications/sixteencloud.desktop
%{_datadir}/icons/hicolor/512x512/apps/sixteencloud.png
