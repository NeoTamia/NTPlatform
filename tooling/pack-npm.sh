#!/usr/bin/env bash
set -euo pipefail

# Keep the workspace layout so Bun resolves both workspace:* and catalog: (including peers).
# Exclude development scripts and private tooling from the published manifests.
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
cp package.json "$stage/"
mkdir -p dist/npm
paths=$(jq -er '.packages | keys[] | select(startswith("packages/"))' release-please-config.json)

# Hosts and plugins must share these runtimes. Only widen the pins in the staging
# workspace. For release candidates, stop before the untested stable release.
peers=$(jq -ce '.workspaces.catalog |
  {effect, "@casl/ability", "@casl/vue", "drizzle-orm", elysia, vue, "vue-router", nuxt, "@nuxt/ui", tailwindcss} |
  map_values(if contains("-") then ">=\(.) <\(split("-")[0])" else "^\(.)" end)
' package.json)

for path in $paths; do
  mkdir -p "$stage/$path"
  jq -e --argjson peers "$peers" '
    select(.private != true and .publishConfig.access == "public") |
    # Peers listed under publishConfig reach the published manifest only: optional peers the
    # workspace declared would be linked by Bun and resolved against the wrong TypeScript.
    .peerDependencies = ((.peerDependencies // {}) + (.publishConfig.peerDependencies // {})) |
    .peerDependenciesMeta = ((.peerDependenciesMeta // {}) + (.publishConfig.peerDependenciesMeta // {})) |
    if .peerDependencies == {} then del(.peerDependencies) else . end |
    if .peerDependenciesMeta == {} then del(.peerDependenciesMeta) else . end |
    del(.publishConfig.peerDependencies, .publishConfig.peerDependenciesMeta, .scripts, .devDependencies) |
    if .peerDependencies then
      .peerDependencies |= with_entries(.value = ($peers[.key] // .value))
    else . end
  ' "$path/package.json" > "$stage/$path/package.json"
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
  jq -e --arg name "@neotamia/ntplatform-${path#packages/}" --argjson peers "$peers" '
    ((.dependencies + .optionalDependencies // {}) | keys[] | select(in($peers)) |
      error("\($name) must declare \(.) as a peer")),
    .name == $name and
    all(.peerDependencies // {} | to_entries[]; .value == ($peers[.key] // .value)) and
    all((.dependencies, .peerDependencies, .optionalDependencies)[]?;
      test("^(workspace|catalog|link|file):") | not)
  ' <<< "$manifest" > /dev/null
  files=$(tar -tzf "$archive")
  for entry in LICENSE $(jq -r '.exports[] | ltrimstr("./")' <<< "$manifest"); do
    grep -Fxq "package/$entry" <<< "$files" || { echo "$path is missing $entry" >&2; exit 1; }
  done
done
