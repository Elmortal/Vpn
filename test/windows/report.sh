#!/bin/bash
# Кладёт отчёт и снимки в git-объекты, чтобы их можно было прочитать через API.
list=""
for f in e2e/*; do
  [ -f "$f" ] || continue
  sha=$(base64 -w0 "$f" | jq -Rs '{content: ., encoding: "base64"}' | gh api "repos/$GITHUB_REPOSITORY/git/blobs" --input - -q .sha)
  list="$list$(basename "$f")=$sha "
done
echo "::notice title=report-$1::$list"
