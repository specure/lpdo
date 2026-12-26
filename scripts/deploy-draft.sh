#!/bin/sh
# Install a draft release (scripts/build-draft.sh X.Y.Z) on the LPDO server:
# lpdo-cli and lpdo-server sent through the restricted deploy key, then
# installed by the server's lpdo-update (scripts/lpdo-update), which says how
# the service stands.
#
#   scripts/deploy-draft.sh 0.27.8
#   scripts/deploy-draft.sh status
#
# The server is the SSH host LPDO_DEPLOY_HOST (default: lpdo-update) — an
# entry in ~/.ssh/config with the server's address and the deploy key:
#
#   Host lpdo-update
#     HostName <the server>
#     User <you>
#     IdentityFile ~/.ssh/lpdo_update
#     IdentitiesOnly yes

set -eu

host=${LPDO_DEPLOY_HOST:-lpdo-update}
drafts=${LPDO_DRAFTS:-$HOME/lpdo-drafts}
ssh_() { ssh -o BatchMode=yes -T "$host" "$@"; }

case "${1:-}" in
  "" | -h | --help)
    echo "usage: $0 X.Y.Z | status" >&2
    exit 2
    ;;
  status)
    ssh_ status
    exit 0
    ;;
esac

v=$1
for p in cli server; do
  f="$drafts/lpdo-${p}_${v}_amd64.deb"
  [ -f "$f" ] || { echo "no $f — build it first: scripts/build-draft.sh $v" >&2; exit 1; }
done
for p in cli server; do
  ssh_ "put $p" < "$drafts/lpdo-${p}_${v}_amd64.deb"
done
ssh_ install
