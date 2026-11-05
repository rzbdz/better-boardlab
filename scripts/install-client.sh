#!/usr/bin/env bash
# Install (or update) the boards CLI and the agent skills on a user's machine (a build server, a laptop), set up to use
# the boardd on another machine.
#
#   scripts/install-client.sh <user@host|local> --remote <url> [--user NAME] [--grant ADMIN@BOARDD_HOST]
#                             [--with-bsp [--site DIR]] [--allow-dirty]
#
#   --remote URL    the boardd to use: ssh://boardlab@boardd-host (networks that only let ssh through) or
#                   https://host/boardlab/ (through the proxy serving its page; add --user and type the password)
#   --user NAME     who you are on that boardd (default: the login on the target)
#   --grant A@H     with an ssh:// remote: add the target's ssh key to the tunnel account on the boardd host, as
#                   admin A@H, restricted to forwarding to boardd's port (restrict,port-forwarding,permitopen)
#   --with-bsp      also install the bsp client (vendor/bsp-dev-loop) for SDK work, and with --site a bsp site
#
# Installs to ~/.local/share/boardlab and ~/.local/bin/boards. boards needs Node >= 24; a target without it gets one
# under ~/.local/share/boardlab/node (fetched here, so the target needs no internet). Skills go into every agent
# skill directory found (Claude Code, opencode, hermes): `boards`, and with --with-bsp the bsp skills, told that boards
# are leased through boardlab while `bsp sdk` stays theirs.
set -euo pipefail
cd "$(dirname "$0")/.."
TARGET=${1:?usage: scripts/install-client.sh <user@host|local> --remote <url> [--user NAME] [--grant ADMIN@HOST] [--with-bsp [--site DIR]]}
shift
REMOTE="" USER_NAME="" GRANT="" WITH_BSP=0 SITE="" ALLOW_DIRTY=""
while [[ $# -gt 0 ]]; do
  case $1 in
    --remote) REMOTE=$2; shift 2 ;;
    --user) USER_NAME=$2; shift 2 ;;
    --grant) GRANT=$2; shift 2 ;;
    --with-bsp) WITH_BSP=1; shift ;;
    --site) SITE=$2; shift 2 ;;
    --allow-dirty) ALLOW_DIRTY=--allow-dirty; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[[ -n $REMOTE ]] || { echo "--remote is required (ssh://boardlab@host or https://host/boardlab/)" >&2; exit 2; }
NODE_VERSION=${BOARDS_NODE_VERSION:-v24.13.0}
SSH=(ssh -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=accept-new)
on() { if [[ $TARGET == local ]]; then bash -c "$1"; else "${SSH[@]}" "$TARGET" "$1"; fi; }
feed() { if [[ $TARGET == local ]]; then bash -c "$1"; else "${SSH[@]}" "$TARGET" "$1"; fi; }

REV=$(git rev-parse --short HEAD)
[[ -z $(git status --porcelain --untracked-files=no -- src skills) ]] || [[ -n $ALLOW_DIRTY ]] || { echo "uncommitted changes in src/ or skills/; commit or pass --allow-dirty" >&2; exit 1; }
[[ -f dist/cli.js ]] || { echo "build first: pnpm install && pnpm run build" >&2; exit 1; }

echo "==> boards CLI $REV -> $TARGET"
tar -czf - dist/*.js skills/boards | feed "set -e; D=~/.local/share/boardlab; rm -rf \$D/dist \$D/skills; mkdir -p \$D; tar -xzf - -C \$D; echo $REV > \$D/REVISION"

# Node >= 24 (node:sqlite is not needed by the client, but the bundle targets Node 24).
if ! on 'command -v node >/dev/null && [ "$(node -p "process.versions.node.split(\".\")[0]")" -ge 24 ]'; then
  ARCH=$(on 'uname -m')
  case $ARCH in x86_64) NA=x64 ;; aarch64) NA=arm64 ;; *) echo "no Node build for $ARCH here: install Node >= 24 on $TARGET yourself" >&2; exit 1 ;; esac
  F=node-$NODE_VERSION-linux-$NA.tar.xz
  CACHE=${XDG_CACHE_HOME:-$HOME/.cache}/boardlab
  mkdir -p "$CACHE"
  if [[ ! -s $CACHE/$F ]]; then curl -fsSL -o "$CACHE/$F.part" "https://nodejs.org/dist/$NODE_VERSION/$F"; mv -f "$CACHE/$F.part" "$CACHE/$F"; fi
  echo "==> Node $NODE_VERSION for $ARCH (the target's own is older than 24)"
  feed "set -e; D=~/.local/share/boardlab/node; rm -rf \$D; mkdir -p \$D; tar -xJf - -C \$D --strip-components=1" < "$CACHE/$F"
  NODE='$HOME/.local/share/boardlab/node/bin/node'
else
  NODE=node
fi
on "set -e; mkdir -p ~/.local/bin; printf '%s\n' '#!/bin/sh' 'exec $NODE \"\$HOME/.local/share/boardlab/dist/cli.js\" \"\$@\"' > ~/.local/bin/boards; chmod +x ~/.local/bin/boards"

if [[ -n $GRANT && $REMOTE == ssh://* ]]; then
  TUNNEL=${REMOTE#ssh://}; TUNNEL=${TUNNEL%%/*}; TUNNEL_USER=${TUNNEL%@*}; TUNNEL_USER=${TUNNEL_USER:-boardlab}
  KEY=$(on 'set -e; [ -s ~/.ssh/id_ed25519.pub ] || ssh-keygen -q -t ed25519 -N "" -f ~/.ssh/id_ed25519; cat ~/.ssh/id_ed25519.pub')
  echo "==> allow $TARGET to reach boardd through $TUNNEL_USER@${GRANT#*@}"
  "${SSH[@]}" "$GRANT" "set -e; id $TUNNEL_USER >/dev/null 2>&1 || useradd --create-home --shell /bin/sh $TUNNEL_USER
    H=\$(getent passwd $TUNNEL_USER | cut -d: -f6); mkdir -p \$H/.ssh; touch \$H/.ssh/authorized_keys
    LINE='restrict,port-forwarding,permitopen=\"127.0.0.1:38127\" $KEY'
    grep -qF '$KEY' \$H/.ssh/authorized_keys || echo \"\$LINE\" >> \$H/.ssh/authorized_keys
    chown -R $TUNNEL_USER: \$H/.ssh; chmod 700 \$H/.ssh; chmod 600 \$H/.ssh/authorized_keys"
fi

echo "==> connect to $REMOTE"
if [[ $REMOTE == http* && -n $USER_NAME ]]; then
  read -r -s -p "password for $USER_NAME on $REMOTE: " PASSWORD; echo
  printf '%s' "$PASSWORD" | feed "~/.local/bin/boards remote set '$REMOTE' --user '$USER_NAME' --password-stdin"
else
  on "~/.local/bin/boards remote set '$REMOTE' ${USER_NAME:+--user '$USER_NAME'}"
fi

SKILLS='for d in ~/.claude/skills ~/.config/opencode/skill ~/.hermes/skills/embedded; do [ -d "$(dirname $d)" ] || continue; mkdir -p $d; echo $d; done'
DIRS=$(on "$SKILLS")
[[ -n $DIRS ]] || DIRS=$(on 'mkdir -p ~/.claude/skills; echo ~/.claude/skills')
for d in $DIRS; do on "rm -rf $d/boards && cp -r ~/.local/share/boardlab/skills/boards $d/boards && echo 'installed boards -> $d/boards'"; done

if [[ $WITH_BSP == 1 ]]; then
  echo "==> bsp client (SDK work) from vendor/bsp-dev-loop"
  [[ -f vendor/bsp-dev-loop/deploy/install-client.sh ]] || { echo "vendor/bsp-dev-loop is empty: git submodule update --init vendor/bsp-dev-loop" >&2; exit 1; }
  (cd vendor/bsp-dev-loop && deploy/install-client.sh "$TARGET" ${SITE:+--site "$SITE"} --allow-dirty)
  for s in vendor/bsp-dev-loop/skills/*/; do
    n=$(basename "$s")
    # The bsp skill teaches board leases too; with boardlab those go through `boards`.
    awk -v note=skills/boards/with-bsp.md 'NR == 1 && /^---$/ { front = 1; print; next }
      front && /^---$/ { print; while ((getline line < note) > 0) print line; front = 0; next } { print }' "$s/SKILL.md" > /tmp/boardlab-skill-$n.md
    for d in $DIRS; do
      tar -C "$s" -czf - . | feed "set -e; rm -rf $d/$n; mkdir -p $d/$n; tar -xzf - -C $d/$n"
      feed "cat > $d/$n/SKILL.md" < /tmp/boardlab-skill-$n.md
      echo "installed $n -> $d/$n"
    done
    rm -f /tmp/boardlab-skill-$n.md
  done
fi
echo "==> done: on $TARGET run \`boards list\` (~/.local/bin must be on PATH)"
