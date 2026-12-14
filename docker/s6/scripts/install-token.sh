#!/bin/sh
# The app's installation secret, handed to the API as a file (#425).
#
# The desktop and start.sh give the container OPENBOT_INSTALL_TOKEN once. This oneshot runs as root
# before the API and the computer, keeps the secret in its own volume (/opt/turno-install, outside
# the Hermes home and every folder a Bot may share), gives it to apiuser as 0400, points the API at
# it, and takes the variable out of the s6 environment so the computer service and the Bot's shell
# never inherit it.
#
# THE FILE WINS OVER THE ENVIRONMENT. A rotation writes the file; the environment is only the seed
# for a fresh volume. Without this rule the old secret would come back on the next `up`, which is
# exactly what a rotation must prevent.
set -eu
token="${OPENBOT_INSTALL_TOKEN:-}"
file=/opt/turno-install/install-token
old=/opt/data/install-token

if [ ! -s "$file" ]; then
  # v2 kept the secret in the Hermes home, which is a share root. Move it out on the first start of
  # this version, and delete the old copy: the leak was the file being there.
  if [ -s "$old" ]; then
    mkdir -p /opt/turno-install
    cp "$old" "$file"
    chown apiuser:apiuser "$file"
    chmod 0400 "$file"
    rm -f "$old"
  elif [ -n "$token" ]; then
    mkdir -p /opt/turno-install
    temporary="$(mktemp /opt/turno-install/.install-token.XXXXXX)"
    printf '%s\n' "$token" >"$temporary"
    chown apiuser:apiuser "$temporary"
    chmod 0400 "$temporary"
    mv "$temporary" "$file"
    chown apiuser:apiuser "$file"
    chmod 0400 "$file"
  fi
fi
# A s6 that fell between the copy above and its remove leaves both files. The new one is the live
# one; the old copy is still inside the share root, so it goes on the next start.
if [ -s "$file" ] && [ -e "$old" ]; then
  rm -f "$old"
fi
# The directory is apiuser's, 0700: root can still write the file beside it, the computer (pwuser)
# and every Bot's shell cannot even list it.
install -d -m 0700 -o apiuser -g apiuser /opt/turno-install
chown apiuser:apiuser /opt/turno-install
chmod 0700 /opt/turno-install
[ -s "$file" ] || exit 0

printf '%s' "$file" >/run/s6/container_environment/OPENBOT_INSTALL_TOKEN_FILE
rm -f /run/s6/container_environment/OPENBOT_INSTALL_TOKEN
