#!/bin/sh
# The server's persistent folders, prepared as the container prepares them, by the image's own
# scripts: the owners and modes of the AI accounts (#395) and the install secret's file (#425). It
# runs after the restore, whose folders arrive with the owners the Docker install left.
set -eu
set -a
. /opt/turno-env
set +a
mkdir -p /run/s6/container_environment
/bin/sh /etc/s6-overlay/scripts/model-accounts-home.sh
# The app writes the machine's environment at every start, from its own vault, so here it is the app
# that knows the live secret. A file left by another installation would lock the app out.
if [ -n "${OPENBOT_INSTALL_TOKEN:-}" ] && [ -s /opt/turno-install/install-token ] \
  && [ "$(cat /opt/turno-install/install-token)" != "$OPENBOT_INSTALL_TOKEN" ]; then
  rm -f /opt/turno-install/install-token
fi
/bin/sh /etc/s6-overlay/scripts/install-token.sh
