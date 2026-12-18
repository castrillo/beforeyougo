#!/usr/bin/env bash
# Downloads every image listed in img/sources.tsv (filename <TAB> source URL)
# into img/, skipping files that are already there.
set -u
cd "$(dirname "$0")/.."
UA="beforeyougo-image-mirror/1.0 (https://beforeyougo.art; https://github.com/castrillo/beforeyougo)"
failed=0
while IFS=$'\t' read -r name url; do
  [ -z "${name:-}" ] && continue
  out="img/$name"
  [ -s "$out" ] && continue
  ok=0
  for attempt in 1 2 3 4; do
    if curl -fsSL --max-time 120 -A "$UA" -o "$out.part" "$url" \
       && file -b --mime-type "$out.part" | grep -q '^image/'; then
      mv "$out.part" "$out"; ok=1; echo "ok    $name"; break
    fi
    rm -f "$out.part"
    sleep $((attempt * 15))
  done
  if [ "$ok" -ne 1 ]; then echo "FAILED $name  <-  $url"; failed=$((failed + 1)); fi
  sleep 2
done < img/sources.tsv
echo "failed: $failed"
[ "$failed" -eq 0 ]
