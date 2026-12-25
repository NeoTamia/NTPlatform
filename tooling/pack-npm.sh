#!/usr/bin/env bash
set -euo pipefail

# Keep the workspace layout so Bun resolves both workspace:* and catalog: (including peers).
# Exclude development scripts and private tooling from the published manifests.
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp package.json "$stage/"
mkdir -p dist/npm
paths=$(jq -er '.packages | keys[] | select(startswith("packages/"))' release-please-config.json)

for path in $paths; do
  mkdir -p "$stage/$path"
  jq -e 'select(.private != true and .publishConfig.access == "public") |
    del(.scripts, .devDependencies)' "$path/package.json" > "$stage/$path/package.json"
  cp LICENSE "$stage/$path/"
  if [[ -f "$path/README.md" ]]; then cp "$path/README.md" "$stage/$path/"; fi
  while read -r entry; do
    cp -R "$path/$entry" "$stage/$path/"
  done < <(jq -r '.files[]' "$path/package.json")
done

for path in $paths; do
  archive="$PWD/dist/npm/${path#packages/}.tgz"
  bun pm pack --cwd "$stage/$path" --ignore-scripts --quiet --filename "$archive"
  manifest=$(tar -xOzf "$archive" package/package.json)
  jq -e --arg name "@neotamia/ntplatform-${path#packages/}" '
    .name == $name and
    ([.dependencies, .peerDependencies, .optionalDependencies] | map(. // {}) | add |
      all(.[]; test("^(workspace|catalog|link|file):") | not))
  ' <<< "$manifest" > /dev/null
  files=$(tar -tzf "$archive")
  for entry in LICENSE $(jq -r '.exports[] | ltrimstr("./")' <<< "$manifest"); do
    grep -Fxq "package/$entry" <<< "$files" || { echo "$path is missing $entry" >&2; exit 1; }
  done
done
