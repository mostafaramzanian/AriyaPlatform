#!/usr/bin/env bash
# R2.5.1 (Gate 2) — REAL LINUX PDF RENDERING, WITH AN INDEPENDENT VERIFIER.
#
# Run inside a Debian container with the workspace mounted at /work:
#   docker run --rm -v E:/Ariya-Dev:/work -v E:/Ariya-Dev/.tmp-r251/linux-out:/out \
#     -w /work node:24-bookworm-slim bash /work/apps/api/scripts/r251-linux-render.sh
#
# The script is committed here, not kept in `.tmp-r251/`, so the evidence it produces can be
# reproduced from a clean checkout. `.tmp-r251/**` is gitignored (`.gitignore:121`, `.tmp-*`), so a
# harness left there would be evidence nobody else can re-run.
#
# WHY poppler-utils VERIFIES THE OUTPUT. The claim under test is "a real, parseable, multi-page
# Persian PDF". Checking it with this repository's own extractor would make the claim partly
# self-referential. `pdfinfo` and `pdftotext` are a THIRD-PARTY implementation that has never seen
# this codebase, so "the pages exist and the codes are in the text" is an observation about the file,
# not about the renderer's opinion of itself.
set -euo pipefail

OUT=/out
mkdir -p "$OUT"

echo "=== platform ==="
uname -a
cat /etc/os-release | head -2

echo "=== installing chromium + poppler-utils ==="
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# `chromium` on Debian bookworm is a real binary at /usr/bin/chromium (not a snap shim).
apt-get install -y -qq --no-install-recommends chromium poppler-utils ca-certificates fonts-dejavu-core
/usr/bin/chromium --version

echo "=== rendering through the SHIPPED artifact ==="
export COMMERCIAL_PDF_BROWSER_PATH=/usr/bin/chromium
node /work/apps/api/scripts/r251-linux-render.mjs /work "$OUT"

echo "=== independent verification (poppler, not this repository) ==="
pdfinfo "$OUT/linux-render.pdf" | tee "$OUT/pdfinfo.txt"
PAGES=$(pdfinfo "$OUT/linux-render.pdf" | awk '/^Pages:/ {print $2}')
echo "PAGES=$PAGES"
test "$PAGES" -ge 2 || { echo "FAIL: expected a multi-page document, got $PAGES page(s)" >&2; exit 1; }

pdftotext -layout "$OUT/linux-render.pdf" "$OUT/linux-render.txt"
for CODE in R251-LNX-001 R251-LNX-002 R251-LNX-003; do
  if ! grep -q "$CODE" "$OUT/linux-render.txt"; then
    echo "FAIL: $CODE is not in the extracted text" >&2
    exit 1
  fi
  echo "found $CODE"
done

SIG=$(head -c 5 "$OUT/linux-render.pdf")
test "$SIG" = "%PDF-" || { echo "FAIL: not a PDF ($SIG)" >&2; exit 1; }

echo "=== VERDICT: LINUX RENDER VERIFIED ==="
{
  echo "{"
  echo "  \"gate\": \"G2-linux\","
  echo "  \"verdict\": \"VERIFIED\","
  echo "  \"pages\": $PAGES,"
  echo "  \"codesFound\": [\"R251-LNX-001\",\"R251-LNX-002\",\"R251-LNX-003\"],"
  echo "  \"verifiedBy\": \"poppler-utils (pdfinfo + pdftotext), independent of the repository\","
  echo "  \"kernel\": \"$(uname -r)\","
  echo "  \"distro\": \"$(. /etc/os-release && echo "$PRETTY_NAME")\","
  echo "  \"chromium\": \"$(/usr/bin/chromium --version)\""
  echo "}"
} > "$OUT/linux-verification.json"
cat "$OUT/linux-verification.json"