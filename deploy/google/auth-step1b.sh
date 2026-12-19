#!/bin/bash
echo "--- scope flags"; gog auth add --help 2>&1 | grep -iE -A3 "gmail-scope|scope" | head -30
echo "=== done"
