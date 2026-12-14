#!/bin/sh
# #491 M2 — mount the data disk before Postgres, /opt/data, /workspace and /profiles.
# The disk is created by the app (M5); on a fresh VM it may be absent and Postgres fails loud.
set -eu

DATA=${TURNO_DATA_DEVICE:-/dev/vdb}
if [ ! -b "$DATA" ]; then
  echo "data-mount: $DATA is missing; Postgres cannot start without the data disk" > /dev/console
  exit 1
fi

# FORMAT ONLY WHEN THE APP ASKS, AND ONLY AN EMPTY DEVICE. The app creates the disk empty (no tool on
# the Mac) and boots once with turno.format_data=1. blkid -p answers 2 only when it read the device
# and found no signature; any other answer (a filesystem, or a read error) never formats.
mkdir -p /var/lib/postgresql
if ! mountpoint -q /var/lib/postgresql; then
  set +e
  blkid -p "$DATA" >/dev/null 2>&1
  probe=$?
  set -e
  if [ "$probe" -eq 2 ]; then
    if grep -qw 'turno.format_data=1' /proc/cmdline; then
      mkfs.ext4 -q -L turno-data -E lazy_itable_init=1,lazy_journal_init=1 "$DATA"
      echo "data-mount: $DATA was empty and the app asked; formatted" > /dev/console
    else
      echo "data-mount: $DATA has no filesystem and the app did not ask for one; refusing" > /dev/console
      exit 1
    fi
  elif [ "$probe" -ne 0 ]; then
    echo "data-mount: could not read $DATA (blkid $probe); refusing" > /dev/console
    exit 1
  fi
  mount -t ext4 "$DATA" /var/lib/postgresql
  echo "data-mount: $DATA mounted at /var/lib/postgresql" > /dev/console
  # The app only ever grows the file; grow the filesystem to it, online and non-destructive.
  resize2fs "$DATA" >/dev/null 2>&1 || echo "data-mount: resize2fs did not grow $DATA" > /dev/console
fi

# The other persistent directories live on the same disk as subdirectories, bound over /.
for dir in opt/data opt/turno-install workspace profiles; do
  mkdir -p "/$dir"
  src="/var/lib/postgresql/$dir"
  [ -d "$src" ] || mkdir -p "$src"
  mountpoint -q "/$dir" || mount --bind "$src" "/$dir"
done

# THE IMAGE WAS BUILT ON macOS, WHICH CANNOT SET THE OWNERS THE IMAGE NAMES. `mke2fs -d` takes the
# numbers from the extracted tree, and the extraction ran as the person building it, so every inode
# in the rootfs belongs to that uid and not to the guest's apiuser. The server runs as apiuser and
# writes the installation's model settings under its home; with the home owned by somebody else the
# read is EACCES and `/api/models` says the installation has no usable model, which is the screen
# that refuses every message. Normalise only the writable directories, at the top for the data
# disk so a restored profile is not walked on every boot.
chown -R apiuser:apiuser /home/apiuser
chmod 0750 /home/apiuser
chown apiuser:apiuser /opt/data
# The Bot's computer runs as pwuser, as in the Docker image (#491 B-02): its folders are its own.
for dir in workspace profiles; do
  chown pwuser:pwuser "/$dir"
done
