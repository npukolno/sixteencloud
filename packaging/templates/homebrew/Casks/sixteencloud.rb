cask "sixteencloud" do
  version "@VERSION@"
  sha256 "@ZIP@"

  url "@BASE@.zip"
  name "SixteenCloud"
  desc "Unofficial SoundCloud desktop client with synced lyrics and an equalizer"
  homepage "https://sixteencloud.ocb2016.me/"

  depends_on arch: :x86_64
  app "SixteenCloud.app"
end
