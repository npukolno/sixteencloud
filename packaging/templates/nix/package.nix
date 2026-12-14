{ lib, appimageTools, fetchurl }:
let
  pname = "sixteencloud";
  version = "@VERSION@";
  src = fetchurl {
    url = "@BASE@.AppImage";
    hash = "@SRI@";
  };
  contents = appimageTools.extractType2 { inherit pname version src; };
in
appimageTools.wrapType2 {
  inherit pname version src;
  extraInstallCommands = ''
    install -Dm644 ${contents}/*.desktop $out/share/applications/sixteencloud.desktop
    sed -i 's/^Exec=.*/Exec=sixteencloud %U/' $out/share/applications/sixteencloud.desktop
    cp -r ${contents}/usr/share/icons $out/share/
    sed -i '2i export SIXTEENCLOUD_MANAGED=1' $out/bin/sixteencloud
  '';
  meta = {
    description = "Unofficial SoundCloud client with synced lyrics and an equalizer";
    homepage = "https://sixteencloud.ocb2016.me/";
    license = lib.licenses.mit;
    platforms = [ "x86_64-linux" ];
    mainProgram = pname;
  };
}
