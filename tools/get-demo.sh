#!/bin/sh
# Download the two radar scans for the Columbus demo (about 20 MB) from NOAA's public archive.
set -e
cd "$(dirname "$0")/../public/data/columbus-2024-08-17"
base=https://unidata-nexrad-level2.s3.amazonaws.com/2024/08/17
for f in KILN/KILN20240817_214815_V06 KCLE/KCLE20240817_214600_V06; do
  [ -s "$(basename "$f")" ] || curl -fsS -o "$(basename "$f")" "$base/$f"
done
