#!/bin/sh
# Pulls the latest code and rebuilds the site from the tour API.
# Run by cron so new or edited tours appear without anyone deploying:
#   0 * * * * /code/vngt-ib/deploy/rebuild.sh >> /var/log/vngt-ib-build.log 2>&1
#
# Settings live in /code/vngt-ib/.env (not in git), for example:
#   SITE_URL=https://vngrouptourist.com
#   GA_ID=G-XXXXXXXXXX
#   WHATSAPP=84931867376
# A failed build leaves the live site untouched (see scripts/build.mjs).

set -e
cd "$(dirname "$0")/.."

# Only the build's own settings: .env also holds the enquiry service's secrets,
# whose values (passwords with spaces) a shell must not parse.
if [ -f .env ]; then
    for k in SITE_URL API_BASE GA_ID WHATSAPP; do
        v=$(grep -E "^$k=" .env | tail -1 | cut -d= -f2-)
        [ -n "$v" ] && export "$k=$v"
    done
fi

echo "== $(date '+%Y-%m-%d %H:%M:%S')"
OLD=$(git rev-parse HEAD)
git pull --ff-only --quiet
NEW=$(git rev-parse HEAD)

# Reinstall only when dependencies changed
if [ ! -d node_modules ] || [ package-lock.json -nt node_modules ]; then
    npm ci --no-audit --no-fund
    touch node_modules
fi

# The enquiry service (server/) runs on its own; restart it when its code or packages change.
if [ "$OLD" != "$NEW" ] && git diff --name-only "$OLD" "$NEW" | grep -qE '^(server/|package-lock\.json)'; then
    systemctl restart vngt-ib-leads 2>/dev/null && echo "enquiry service restarted" || true
fi

npm run --silent build
