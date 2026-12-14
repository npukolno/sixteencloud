#!/usr/bin/env bash
# Explicitly invoked by a maintainer, never from the tag workflow.
set -euo pipefail
channel=${1:-}
case "$channel" in
  winget|homebrew|npm) ;;
  *) echo 'Usage: bash packaging/submit.sh winget|homebrew|npm [--submit]' >&2; exit 2 ;;
esac
version=$(node -p "require('./package.json').version")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
repo=npukolno/sixteencloud
work=$(mktemp -d)
base="SixteenCloud.Setup.$version"
out="$work/manifests"
case "$channel" in
  winget) formats=(exe) ;;
  homebrew) formats=(zip) ;;
  npm) formats=(exe zip AppImage) ;;
esac
patterns=(-p SHA256SUMS)
for ext in "${formats[@]}"; do patterns+=(-p "$base.$ext"); done
gh release download "v$version" -R "$repo" -D "$work" "${patterns[@]}"
for ext in "${formats[@]}"; do
  (cd "$work" && awk -v file="$base.$ext" '$2 == file {print $1 "  " file}' SHA256SUMS | sha256sum -c --strict)
done
node scripts/distribution.mjs "$channel" "$work" "$out"
echo "Prepared $out/$channel"
if [[ $channel == npm ]]; then
  (cd "$out/npm" && npm pack --dry-run)
fi
if [[ ${2:-} != --submit ]]; then exit 0; fi
if [[ $channel == npm ]]; then
  cd "$out/npm"
  npm publish --access public
  exit
fi
if [[ $channel == winget ]]; then
  upstream=microsoft/winget-pkgs
  fork="${WINGET_FORK:?Set WINGET_FORK to your existing owner/winget-pkgs fork}"
  dest="manifests/o/ocb2016/SixteenCloud/$version"
else
  upstream=npukolno/homebrew-tap
  fork=$upstream
  dest=Casks
fi
branch="sixteencloud-$version"
git clone --filter=blob:none --depth=1 --sparse "https://github.com/$upstream.git" "$work/repo"
cd "$work/repo"
git sparse-checkout set "$dest"
git switch -c "$branch"
mkdir -p "$dest"
if [[ $channel == winget ]]; then
  cp "$out/winget/"*.yaml "$dest/"
else
  cp "$out/homebrew/Casks/sixteencloud.rb" "$dest/"
fi
git add -- "$dest"
git commit -m "SixteenCloud $version"
git push "https://github.com/$fork.git" "HEAD:refs/heads/$branch"
head=$branch
if [[ $channel == winget ]]; then head="${fork%%/*}:$branch"; fi
gh pr create -R "$upstream" --head "$head" --title "SixteenCloud $version" \
  --body "Release https://github.com/$repo/releases/tag/v$version"
