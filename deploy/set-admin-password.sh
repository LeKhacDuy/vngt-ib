#!/bin/sh
# Sets the password for the requests page, https://vngrouptourist.com/admin/ (login: admin).
# Run it on the server and type the password when asked:
#   /code/vngt-ib/deploy/set-admin-password.sh
# Only a scrypt hash is stored, in /code/vngt-ib/.env.

set -e
cd "$(dirname "$0")/.."

printf 'New password for /admin/ (at least 10 characters): '
stty -echo; read -r PW; stty echo; printf '\n'
[ "${#PW}" -ge 10 ] || { echo "Too short, nothing changed."; exit 1; }

HASH=$(printf '%s' "$PW" | node -e '
const c = require("crypto"); let p = "";
process.stdin.on("data", d => p += d).on("end", () => {
  const salt = c.randomBytes(16);
  console.log("scrypt:" + salt.toString("hex") + ":" + c.scryptSync(p, salt, 64).toString("hex"));
});')

touch .env
grep -v '^ADMIN_PASSWORD_HASH=' .env > .env.tmp || true
echo "ADMIN_PASSWORD_HASH=$HASH" >> .env.tmp
mv .env.tmp .env
chmod 600 .env
systemctl restart vngt-ib-leads
echo "Done. Open /admin/ and log in as: admin"
