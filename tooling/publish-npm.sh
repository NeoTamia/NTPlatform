#!/usr/bin/env bash
set -euo pipefail

# Release Please can cut several tags on a single commit. Validate the entire batch before
# publishing any of it, then publish dependencies before their consumers.
order=(sdk cache-memory cache-redis core contracts database jobs-postgres jobs-bullmq http auth-better-auth api-client dashboard)
paths=$(jq -r 'map(select(startswith("packages/"))) | unique | .[]' <<< "$RELEASED_PATHS")
declare -A pending=()
for path in $paths; do
  component=$(jq -er --arg path "$path" '.packages[$path].component' release-please-config.json)
  version=$(jq -er --arg path "$path" '.[$path]' .release-please-manifest.json)
  if [[ " ${order[*]} " != *" $component "* || "$path" != "packages/$component" ||
        ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || "$version" == 0.0.0 ]]; then
    echo "Unexpected release: $path@$version" >&2
    exit 1
  fi
  tag="$component-v$version"
  if [[ "$(git rev-parse --verify "refs/tags/$tag^{commit}")" != "$(git rev-parse HEAD)" ]]; then
    echo "$tag does not point to the checked-out release" >&2
    exit 1
  fi
  archive="dist/npm/$component.tgz"
  tar -xOzf "$archive" package/package.json | jq -e --arg version "$version" \
    --arg name "@neotamia/ntplatform-$component" '.name == $name and .version == $version' > /dev/null
  pending[$component]=$version
done

temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
metadata="$temp/metadata.json"
command=(publish)
if [[ -n "${NPM_STAGE_TOKEN:-}" ]]; then
  # New packages have no trusted publisher yet. The bootstrap token can only stage releases.
  export NPM_CONFIG_USERCONFIG="$temp/npmrc"
  echo '//registry.npmjs.org/:_authToken=${NPM_STAGE_TOKEN}' > "$NPM_CONFIG_USERCONFIG"
  command=(stage publish)
  echo "Staging packages for approval on npm"
fi

for component in "${order[@]}"; do
  version=${pending[$component]:-}
  [[ -n "$version" ]] || continue
  archive="dist/npm/$component.tgz"
  status=$(curl --silent --show-error --retry 3 --output "$metadata" --write-out '%{http_code}' \
    "https://registry.npmjs.org/@neotamia%2Fntplatform-$component/$version")
  case "$status" in
    404) npm "${command[@]}" "$archive" --ignore-scripts --access public --registry=https://registry.npmjs.org ;;
    200)
      # A retry after a partial publish must never accept another build of this version.
      integrity="sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
      if [[ "$(jq -er '.dist.integrity' "$metadata")" != "$integrity" ]]; then
        echo "Different archive already published for $component@$version" >&2
        exit 1
      fi
      echo "$component@$version already published"
      ;;
    *) echo "npm registry returned HTTP $status for $component@$version" >&2; exit 1 ;;
  esac
done
