#!/bin/sh
# Install or update boardlab on this machine from a release install.sh has fetched and unpacked: install.sh runs the
# setup.sh of the release it installs, with every option it was given and
#
#   --source <where the release came from>   kept for updates (not for a tarball)
#   --unpacked <the release's directory>     boardlab-<version>/, moved into place
#
#   sh setup.sh --uninstall [--purge]
#
# --core-dumps (kept for updates; --no-core-dumps turns it off): boardd runs in <state>/cores with core files allowed
# (up to 1 GB each), so a crashed worker leaves one there when the kernel's core_pattern is a plain `core`; the
# supervisor keeps the newest two, named after the worker.
#
# As root it sets boardlab up as a service: the program in /opt/boardlab (releases/<version>, `current` links the one in
# use), state in /var/lib/boardlab, the `boardd` systemd unit, and `boardlab` on PATH. As another user it installs only
# the CLI under ~/.local (so does --cli, as root too). Updating swaps `current` and restarts boardd once no board is
# locked; the state, boardd.json and the page's settings are kept. Node >= 24 comes from --node (a node binary, a Node
# tarball, or its URL), PATH, /opt/node, or is fetched from nodejs.org, else from a mirror (BOARDLAB_NODE_MIRROR,
# npmmirror.com by default). A private source's token (--token or BOARDLAB_TOKEN) is kept, readable by this user only.
set -eu
SRC="" UNPACKED="" UNINSTALL="" PURGE="" PORT=38127 HOSTS="" ORIGIN="" FORCE="" NODE_GIVEN="" TOKEN=${BOARDLAB_TOKEN:-} CLI_ONLY="" CORES_GIVEN=""
while [ $# -gt 0 ]; do
  case $1 in
    --source) SRC=$2; shift 2 ;; --unpacked) UNPACKED=$2; shift 2 ;; --from) shift 2 ;; --port) PORT=$2; shift 2 ;; --host) HOSTS="$HOSTS --host $2"; shift 2 ;; --origin) ORIGIN="$ORIGIN --origin $2"; shift 2 ;;
    --node) NODE_GIVEN=$2; shift 2 ;; --token) TOKEN=$2; shift 2 ;; --cli) CLI_ONLY=1; shift ;; --uninstall) UNINSTALL=1; shift ;; --purge) PURGE=1; shift ;; --force) FORCE=1; shift ;;
    --core-dumps) CORES_GIVEN=1; shift ;; --no-core-dumps) CORES_GIVEN=0; shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
say() { printf '==> %s\n' "$*"; }
die() { printf '!! %s\n' "$*" >&2; exit 1; }

if [ "$(id -u)" = 0 ] && [ -z "$CLI_ONLY" ]; then PREFIX=/opt/boardlab STATE=/var/lib/boardlab BIN=/usr/local/bin SERVICE=1; else PREFIX=$HOME/.local/share/boardlab STATE=$HOME/.local/state/boardlab BIN=$HOME/.local/bin SERVICE=""; fi
# How boardd was set up the first time (port, extra addresses, the proxy's origin): an update keeps it unless told
# otherwise.
OFFERED="" CORES=""
if [ -f "$STATE/install.env" ]; then
  GIVEN_PORT=$PORT GIVEN_HOSTS=$HOSTS GIVEN_ORIGIN=$ORIGIN
  . "$STATE/install.env"
  [ "$GIVEN_PORT" != 38127 ] && PORT=$GIVEN_PORT
  [ -n "$GIVEN_HOSTS" ] && HOSTS=$GIVEN_HOSTS
  [ -n "$GIVEN_ORIGIN" ] && ORIGIN=$GIVEN_ORIGIN
fi
[ "$CORES_GIVEN" = 1 ] && CORES=1
[ "$CORES_GIVEN" = 0 ] && CORES=""

# The token a private release source takes, kept from the first install.
[ -z "$TOKEN" ] && [ -r "$PREFIX/release-token" ] && TOKEN=$(cat "$PREFIX/release-token")

if [ -n "$UNINSTALL" ]; then
  [ -n "$SERVICE" ] && { systemctl disable --now boardd.service 2>/dev/null || true; rm -f /etc/systemd/system/boardd.service; systemctl daemon-reload; }
  rm -f "$BIN/boardlab" "$BIN/boards"; rm -rf "$PREFIX"
  [ -n "$PURGE" ] && rm -rf "$STATE"
  say "boardlab removed${PURGE:+ with its state}"; exit 0
fi

# Node >= 24. On RISC-V, Node's Sparkplug compiler crashes some cores: off there, from the first run on.
FLAGS=""; [ "$(uname -m)" = riscv64 ] && FLAGS="--no-sparkplug"
NODE=""
node_ok() { [ -n "$1" ] && [ -x "$1" ] && [ "$("$1" $FLAGS -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 24 ]; }
# A Node tarball (path or URL) unpacked as this install's own Node.
unpack_node() {
  rm -rf "$PREFIX/node.new"; mkdir -p "$PREFIX/node.new"
  case $1 in
    http://*|https://*) curl -fsSL --connect-timeout 15 "$1" ;;
    *) cat "$1" ;;
  esac | case $1 in *.tar.gz|*.tgz) tar -xz -C "$PREFIX/node.new" --strip-components=1 ;; *) tar -xJ -C "$PREFIX/node.new" --strip-components=1 ;; esac 2>/dev/null \
    && node_ok "$PREFIX/node.new/bin/node" && rm -rf "$PREFIX/node" && mv "$PREFIX/node.new" "$PREFIX/node"
}
if [ -n "$NODE_GIVEN" ]; then
  case $NODE_GIVEN in
    *.tar.xz|*.tar.gz|*.tgz) mkdir -p "$PREFIX"; unpack_node "$NODE_GIVEN" || die "--node $NODE_GIVEN: not a Node >= 24 tarball for this machine" ;;
    *) node_ok "$NODE_GIVEN" || die "--node $NODE_GIVEN: not a Node >= 24 that runs here"
       mkdir -p "$PREFIX/node/bin"; [ "$NODE_GIVEN" -ef "$PREFIX/node/bin/node" ] || cp "$NODE_GIVEN" "$PREFIX/node/bin/node.new"; [ -f "$PREFIX/node/bin/node.new" ] && mv -f "$PREFIX/node/bin/node.new" "$PREFIX/node/bin/node" ;;
  esac
fi
for n in "$PREFIX/node/bin/node" "$(command -v node 2>/dev/null || true)" /opt/node/bin/node; do
  node_ok "$n" && { NODE=$n; break; }
done
if [ -z "$NODE" ]; then
  case $(uname -m) in
    x86_64) NA=x64; NB="https://nodejs.org/dist ${BOARDLAB_NODE_MIRROR:-https://npmmirror.com/mirrors/node}" ;;
    aarch64) NA=arm64; NB="https://nodejs.org/dist ${BOARDLAB_NODE_MIRROR:-https://npmmirror.com/mirrors/node}" ;;
    riscv64) NA=riscv64; NB="https://unofficial-builds.nodejs.org/download/release ${BOARDLAB_NODE_MIRROR:-}" ;;
    *) die "no Node >= 24 here and none to fetch for $(uname -m): install one, or give it with --node <path|tarball>" ;;
  esac
  V=${BOARDLAB_NODE:-v24.13.0}; [ "$NA" = riscv64 ] && V=${BOARDLAB_NODE:-v24.11.1}
  mkdir -p "$PREFIX"
  for base in $NB; do
    say "fetching Node $V for $(uname -m) from $base"
    unpack_node "$base/$V/node-$V-linux-$NA.tar.xz" && { NODE=$PREFIX/node/bin/node; break; }
  done
  [ -n "$NODE" ] || die "could not fetch Node $V (no internet here?): copy a Node >= 24 for $(uname -m) and run again with --node <path to node or its tarball>"
fi

# The release, unpacked by install.sh.
[ -n "$UNPACKED" ] && [ -f "$UNPACKED/VERSION" ] || die "setup.sh installs a release install.sh has unpacked: run install.sh --from <source>"
DIR=$UNPACKED; VERSION=$(cat "$DIR/VERSION"); REV=$(cat "$DIR/REVISION")
# Every release carries VERSION and REVISION; they are checked before either becomes part of a path. A package.json
# (new packages) must agree with them; historical packages without one remain installable. The bootstrap preserves a
# managed source's release.json for this check but does not interpret new fields itself.
"$NODE" $FLAGS - "$DIR" <<'NODE' || exit 1
const fs = require('fs')
const path = require('path')
const root = process.argv[2]
const fail = message => { console.error(`!! ${message}`); process.exit(1) }
const read = file => { try { return fs.readFileSync(path.join(root, file), 'utf8').trim() } catch { return '' } }
const version = read('VERSION'), revision = read('REVISION')
if (!/^(0|[1-9]\d*)\.\d+\.\d+(?:rc[1-9]\d*)?$/.test(version)) fail('release VERSION is missing or invalid')
// New packages carry the full revision; historical ones used a short hexadecimal one, which is just as safe in paths.
const manifestFile = path.join(root, 'package.json')
const full = fs.existsSync(manifestFile)
if (!(full ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{7,40}$/).test(revision)) fail(full ? 'release REVISION is missing or not a full source revision' : 'release REVISION is missing or not a source revision')
const expected = `boardlab-${version}.tar.gz`
if (path.basename(root) !== `boardlab-${version}` && path.basename(root) !== `${version}-${revision}`) {
  fail(`release directory does not match VERSION (expected ${expected})`)
}
if (fs.existsSync(manifestFile)) {
  let manifest
  try { manifest = JSON.parse(read('package.json')) } catch { fail('release package.json is not valid JSON') }
  if (manifest.name !== 'boardlab' || manifest.version !== version) fail('release package.json does not match VERSION')
}
const sourceFile = path.join(root, '.release-source.json')
if (fs.existsSync(sourceFile)) {
  let source
  try { source = JSON.parse(fs.readFileSync(sourceFile, 'utf8')) } catch { fail('managed release.json is not valid JSON') }
  if (source.version !== version || source.revision !== revision || source.file !== expected) {
    fail('managed release.json does not match the unpacked release identity')
  }
}
NODE
rm -f "$DIR/.release-source.json"
NOW=$(readlink -f "$PREFIX/current" 2>/dev/null || true)
# The release is what is installed, not only the commit: an RC and the stable cut from the same revision (or two RCs of
# it) are different releases, and only skipping on the revision alone would leave `update` saying it installed the
# stable while `current` still is the RC.
if [ -n "$NOW" ] && [ "$(cat "$NOW/REVISION" 2>/dev/null)" = "$REV" ] && [ "$(cat "$NOW/VERSION" 2>/dev/null)" = "$VERSION" ] && [ -z "$FORCE" ]; then say "boardlab $VERSION ($REV) is already installed"; exit 0; fi
say "installing boardlab $VERSION ($REV) in $PREFIX"
# A stable release's own signed tag, when the source is a git repository this machine can ask: that tag names the
# revision being installed, and a tag that names another revision, or does not verify, is refused before the install
# goes anywhere — a release served by mistake, or a tarball swapped for another, never takes a machine. A source with no
# tag at all is an older release (or an RC, which is never tagged) and says nothing either way. A release directory or a
# project API keeps no tags, so the tarball's sha256 from release.json is what those sources are held to.
# own_tag <repository> <version> <revision>
own_tag() {
  command -v git >/dev/null 2>&1 || { say "no git here: the release tag of $2 is not checked"; return 0; }
  tag="v$2"; tmp=$(mktemp -d); asked=""
  for remote in "$1" "https://$1" "git@$1"; do
    rm -rf "$tmp"
    if GIT_TERMINAL_PROMPT=0 git clone -q --bare --no-checkout --filter=blob:none "$remote" "$tmp" 2>/dev/null; then asked=$remote; break; fi
  done
  # A git@ or ssh:// target may be the box's GitHub alias rather than its address; an unreachable source is not an
  # install to refuse (an air-gapped machine installs from a local directory).
  [ -n "$asked" ] || { rm -rf "$tmp"; say "could not reach $1 to check $tag: not checked"; return 0; }
  if ! git -C "$tmp" rev-parse -q --verify "refs/tags/$tag" >/dev/null 2>&1; then
    rm -rf "$tmp"
    say "$tag is not in $1: this release carries no tag (an RC, or a release from before tags were made)"; return 0
  fi
  named=$(git -C "$tmp" rev-parse "refs/tags/$tag^{commit}" 2>/dev/null || true)
  # A release's signed tag says which revision is the release; what is installed must be that revision's tarball.
  git -C "$tmp" verify-tag "$tag" >/dev/null 2>&1 || { rm -rf "$tmp"; die "$1's $tag does not verify (unsigned, or signed by a key this machine does not trust): not installing it"; }
  [ "$named" = "$3" ] || { rm -rf "$tmp"; die "$1's $tag names $named, not this release's revision $3: the release there is not the one in this tarball"; }
  rm -rf "$tmp"
  say "release tag $tag names this revision and verifies"
}
case $SRC in
  ""|*.tar.gz|*.tgz) ;;
  */api/v4/projects/*) say "the release's tag is not checked from a project API" ;;
  *\#*) remote=${SRC%%#*}; case $remote in git@*) own_tag "${remote#git@}" "$VERSION" "$REV" ;; ssh://*) own_tag "${remote#ssh://}" "$VERSION" "$REV" ;; https://*|http://*) own_tag "${remote#https://}" "$VERSION" "$REV" ;; *) own_tag "$remote" "$VERSION" "$REV" ;; esac ;;
  https://*|http://*) own_tag "${SRC#*://}" "$VERSION" "$REV" ;;
  *) own_tag "$SRC" "$VERSION" "$REV" ;;
esac

mkdir -p "$PREFIX/releases" "$STATE" "$BIN"
rm -rf "$PREFIX/releases/$VERSION-$REV"; mv "$DIR" "$PREFIX/releases/$VERSION-$REV"
# Where updates come from: the release this came from (boardd checks it, `boardlab update` installs from it).
case $SRC in ""|*.tar.gz|*.tgz) ;; *) printf '%s\n' "$SRC" > "$PREFIX/release-source" ;; esac
if [ -n "$TOKEN" ]; then (umask 077; printf '%s\n' "$TOKEN" > "$PREFIX/release-token"); fi
# What updates run (install.sh --from <release-source>): the release's own install.sh. Replaced by a rename, never
# written over: it may be the one running (sh reads it as it goes).
cp "$PREFIX/releases/$VERSION-$REV/install.sh" "$PREFIX/install.sh.new" 2>/dev/null && mv -f "$PREFIX/install.sh.new" "$PREFIX/install.sh" || true
# On a service install, `boardlab` on this machine talks to the service's boardd (its state directory's socket).
printf '%s\n' '#!/bin/sh' ${SERVICE:+": \${BOARDS_STATE_DIR:=$STATE}; export BOARDS_STATE_DIR"} "exec $NODE $FLAGS --disable-warning=ExperimentalWarning \"$PREFIX/current/dist/cli.js\" \"\$@\"" > "$BIN/boardlab"; chmod 755 "$BIN/boardlab"; ln -sf boardlab "$BIN/boards"

# boardd's config, made on the first install. Modules a release brings (updates and CLI machines on the page) are added
# to an existing one once, by the first update that has them: one taken out afterwards stays out. OFFERED (kept in
# install.env): those offered already. What is offered is the release's assembly.json — the one file that says this
# distribution's market and the modules it enables; `modules.offered` may add a vendor distribution's own.
ASSEMBLY="$PREFIX/releases/$VERSION-$REV/assembly.json"
[ -f "$ASSEMBLY" ] || ASSEMBLY="$DIR/assembly.json"
assembly_modules() {
  [ -f "$ASSEMBLY" ] || return 1
  "$NODE" $FLAGS -e '
    const fs = require("fs")
    const read = JSON.parse(fs.readFileSync(process.argv[1], "utf8"))
    const ids = Array.isArray(read.modules) ? read.modules.filter(id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) : null
    if (!ids || !ids.length) process.exit(1)
    process.stdout.write(ids.join(" "))' "$ASSEMBLY" 2>/dev/null
}
# A release from before assembly.json (or a fixture) is installed with the modules this distribution has always had:
# the list below is that fallback only, never the source — a release that carries assembly.json is read from it.
OFFER="$(assembly_modules)" || OFFER="system boardctrl local home-assistant script-slots clients feedback alerts console-watch market human sftp-images terminal boardlab"
# Modules this distribution adds on top: listed in modules.offered of the release.
if [ -f "$PREFIX/releases/$VERSION-$REV/dist/modules.offered" ]; then OFFER="$OFFER $(cat "$PREFIX/releases/$VERSION-$REV/dist/modules.offered")"; fi
# The module markets this distribution ships with (assembly.json), recorded for a machine that has none of its own yet.
offer_market() {
  [ -f "$ASSEMBLY" ] || return 0
  "$NODE" $FLAGS -e '
    const fs = require("fs"), [state, assembly] = process.argv.slice(1)
    const read = JSON.parse(fs.readFileSync(assembly, "utf8"))
    const markets = (Array.isArray(read.markets) ? read.markets : []).filter(m => m && typeof m.id === "string" && typeof m.url === "string")
      .map(m => ({ id: m.id, url: m.url, branch: typeof m.branch === "string" ? m.branch : null, commit: null }))
    if (!markets.length) process.exit(0)
    const file = state + "/markets.json"
    const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { markets: [] }
    if (!Array.isArray(current.markets)) process.exit(1)
    if (current.markets.length) process.exit(0)
    fs.writeFileSync(file, JSON.stringify({ markets }, null, 2) + "\n")
    console.log("added the module markets this release ships with: " + markets.map(m => m.id).join(", ") + " (boardd fetches them at its next start)")' "$STATE" "$ASSEMBLY" 2>/dev/null \
    || say "could not record the release's module markets in $STATE/markets.json (add one with: boardlab market add <id> <url>)"
}
# A module a market brings is the machine's own choice (boardlab market add, then its name in boardd.json): it is left
# as a person set it, including when a market no longer offers it (boardd says so at start, and does not remove it).
offer_modules() {
  if [ ! -f "$STATE/boardd.json" ]; then
    # The first configuration is the assembly's modules, each with its defaults. Written from the release's own file,
    # so a module added to or removed from the assembly changes what a new machine runs.
    "$NODE" $FLAGS -e '
      const fs = require("fs"), [file, ids] = process.argv.slice(1)
      const modules = Object.fromEntries(ids.split(" ").filter(Boolean).map(id => [id, {}]))
      fs.writeFileSync(file, JSON.stringify({ modules }, null, 2) + "\n")' "$STATE/boardd.json" "$OFFER" || die "写不了 $STATE/boardd.json"
    OFFERED=$OFFER; offer_market; return 0
  fi
  for m in $OFFER; do
    case " $OFFERED " in *" $m "*) continue ;; esac
    if "$NODE" $FLAGS -e '
      const fs = require("fs"), [file, id] = process.argv.slice(1), config = JSON.parse(fs.readFileSync(file, "utf8"))
      const isMap = value => value !== null && typeof value === "object" && !Array.isArray(value)
      if (!isMap(config)) process.exit(1)
      config.modules ??= {}
      if (!isMap(config.modules)) process.exit(1)
      if (!(id in config.modules)) {
        config.modules[id] = {}
        fs.writeFileSync(file + ".new", JSON.stringify(config, null, 2) + "\n", { mode: fs.statSync(file).mode & 0o777 })
        fs.renameSync(file + ".new", file)
      }' "$STATE/boardd.json" "$m" 2>/dev/null; then OFFERED="${OFFERED:+$OFFERED }$m"
    else say "could not add the $m module to $STATE/boardd.json (not a JSON object with \"modules\"?): add it there by hand"; fi
  done
  # A machine with no market of its own gets the pub one, so its modules have somewhere to come from; one that has any
  # (its site's, a vendor's) keeps exactly what its owner set up.
  offer_market
}

if [ -n "$SERVICE" ]; then
  # A boardd under a supervisor hands over to the new release without a restart: new connections go to it, the old
  # worker keeps its consoles, streams and running tasks until they end. Nothing waits for locks then.
  SUPERVISED=""
  SUPERVISOR=$(cat "$STATE/supervisor.pid" 2>/dev/null || true)
  if [ -n "$SUPERVISOR" ] && kill -0 "$SUPERVISOR" 2>/dev/null && systemctl is-active -q boardd.service 2>/dev/null; then SUPERVISED=$SUPERVISOR; fi
  # One boardd, older than this feature: swap and restart once no board is locked.
  if [ -z "$SUPERVISED" ] && systemctl is-active -q boardd.service 2>/dev/null; then
    for i in $(seq 1 60); do
      held=$(curl -fsS -m 5 -H "Host: 127.0.0.1:$PORT" "http://127.0.0.1:$PORT/api/state" 2>/dev/null | "$NODE" $FLAGS -e 'let t="";process.stdin.on("data",d=>t+=d).on("end",()=>{try{console.log(JSON.parse(t).boards.filter(x=>x.lease).length)}catch{console.log(0)}})' 2>/dev/null || echo 0)
      [ "$held" = 0 ] && break
      [ "$i" = 1 ] && say "$held board(s) locked: waiting for them to be released (up to 10 minutes; --force to not wait)"
      [ -n "$FORCE" ] && break
      sleep 10
    done
  fi
  ln -sfn "releases/$VERSION-$REV" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
  offer_modules
  printf 'PORT=%s\nHOSTS="%s"\nORIGIN="%s"\nOFFERED="%s"\nCORES="%s"\n' "$PORT" "$HOSTS" "$ORIGIN" "$OFFERED" "$CORES" > "$STATE/install.env"
  # Core files of crashed workers, when asked for: boardd runs in their directory (see --core-dumps).
  CORE_UNIT=""
  if [ -n "$CORES" ]; then
    mkdir -p "$STATE/cores"; chmod 700 "$STATE/cores"
    CORE_UNIT="WorkingDirectory=$STATE/cores
LimitCORE=1G"
    case $(cat /proc/sys/kernel/core_pattern 2>/dev/null) in core|core.*) ;; *) say "core dumps: kernel.core_pattern is not a plain 'core' here, so crashed workers' cores go where it says, not to $STATE/cores" ;; esac
  fi
  # The PATH boardd's service runs with. A service does not get a login shell's PATH, and the value it does get is the
  # service manager's compile-time default — not something a machine's own tools are guaranteed to be in. Whatever
  # boardd or a module starts by name is looked for there: `boardctrl` when no tree is configured (1.0.0rc1 met a lab
  # whose boardctrl sits in /usr/local/bin failing every sync with `spawn boardctrl ENOENT`), `ssh`, `git`, `curl`, and
  # `python3`, which a fetched tree's `#!/usr/bin/env python3` CLI needs. The standard system directories come first,
  # then the rest of what a tool on a desktop machine commonly lives in. boardd's own node is an absolute path in
  # ExecStart and needs none of this.
  UNIT_PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/games:/usr/games:/snap/bin"
  unit_text() {
    cat <<EOF
[Unit]
Description=boardd: the board lab (boardlab $VERSION)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=$NODE $FLAGS $PREFIX/current/dist/cli.js serve --supervisor --port $PORT --state-dir $STATE --config $STATE/boardd.json$HOSTS$ORIGIN
Environment=NODE_OPTIONS=--disable-warning=ExperimentalWarning
Environment=PATH=$UNIT_PATH
$CORE_UNIT
Restart=always
RestartSec=2
# A restart is the last resort (an update hands over instead): the browser terminals (tmux sessions) and what is
# running on the boards are not boardd's to end.
KillMode=process

[Install]
WantedBy=multi-user.target
EOF
  }
  # What the running supervisor was started with, but for the release named in its description.
  UNIT_BEFORE=$(grep -v '^Description=' /etc/systemd/system/boardd.service 2>/dev/null || true)
  unit_text > /etc/systemd/system/boardd.service
  systemctl daemon-reload; systemctl enable -q boardd.service
  # What changed in this release, for the page to show when it first serves it: the notes the tarball carries. They are
  # read from the release as installed — `$UNPACKED` has been moved to releases/ by now — which is the file built for
  # exactly this version. A release that carries none removes any older one, so a stale file is never shown as its notes.
  NOTES="$PREFIX/releases/$VERSION-$REV/CHANGELOG.md"
  if [ -f "$NOTES" ]; then cp "$NOTES" "$PREFIX/CHANGELOG.md"; else rm -f "$PREFIX/CHANGELOG.md"; fi
  # The market copies, before the new worker reads them: what a market offers is what its copy says, and a handover or a
  # restart starts a worker that reads the copy as it is on disk. A release whose code no longer loads an old copy's
  # entry (a module that moved to `index.ts`, say) would otherwise come up with every market module failing until a
  # person ran `boardlab market update` — which is what 0.5.5rc7 met. A price this may pay: a market newly broken
  # upstream is loaded as broken, and said; a fetch that fails keeps the copy it has.
  if [ -f "$PREFIX/current/dist/cli.js" ]; then
    say "refreshing the module markets before boardd loads them"
    # `current` still links the previous release here, and that is enough: this only fetches a market's copy, it does
    # not load anything from it. The status is read before the output is indented, so a fetch that failed is said.
    # Never let this stop the install: the shell runs with `set -e`, and a bare assignment from a failing command would
    # end the script here — after `current` was switched, before the handover — leaving the machine serving the old
    # release and saying nothing (1.0.0rc20 met this on a host whose market fetch hit a TLS error).
    if market_out=$("$NODE" $FLAGS "$PREFIX/current/dist/cli.js" market update --all --state-dir "$STATE" 2>&1); then market_status=0; else market_status=$?; fi
    printf '%s\n' "$market_out" | sed 's/^/    /'
    [ "$market_status" -eq 0 ] || say "a market could not be refreshed; the copy it has is used"
  fi
  if [ -n "$SUPERVISED" ]; then
    say "handing over to boardlab $VERSION ($REV) without stopping boardd"
    printf '{"release":"%s","version":"%s","revision":"%s"}\n' "$PREFIX/releases/$VERSION-$REV" "$VERSION" "$REV" > "$STATE/update.json"
    kill -USR2 "$SUPERVISED" 2>/dev/null || SUPERVISED=""
    if [ -n "$SUPERVISED" ]; then
      serving=""
      served=""
      for i in $(seq 1 90); do
        served=$("$NODE" $FLAGS -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(`${s.version} ${s.revision}`)}catch{}' "$STATE/serving.json" 2>/dev/null || true)
        serving=${served##* }
        # The release, not only the revision: an RC and the stable cut from the same commit share the revision, and this
        # release's number is what tells the new worker has taken over.
        [ "$serving" = "$REV" ] && [ "${served%% *}" = "$VERSION" ] && break
        sleep 1
      done
      [ "$serving" = "$REV" ] || { say "the supervisor did not hand over in time; restarting boardd"; rm -f "$STATE/update.json"; SUPERVISED=""; }
    fi
  fi
  [ -z "$SUPERVISED" ] && systemctl restart boardd.service
  # A handover keeps the supervisor, so a changed unit (node, its flags, core dumps, the port) waits for its next start.
  if [ -n "$SUPERVISED" ] && [ "$UNIT_BEFORE" != "$(grep -v '^Description=' /etc/systemd/system/boardd.service)" ]; then
    say "the boardd unit changed; it takes effect at the next 'systemctl restart boardd' (do it while no board is locked)"
  fi
  for i in $(seq 1 30); do curl -fsS -m 2 -o /dev/null -H "Host: 127.0.0.1:$PORT" "http://127.0.0.1:$PORT/api/state" 2>/dev/null && break; sleep 1; done
  # What the worker that now serves did not load. A module failing is not this install's failure — a module a person took
  # out, or one waiting for a dependency, is legitimately not active — but it must not pass unseen: 0.5.5rc7 came up with
  # every market module failing on a stale copy while this script said success. Report, never fail.
  not_loaded=$(curl -fsS -m 5 -H "Host: 127.0.0.1:$PORT" "http://127.0.0.1:$PORT/api/state" 2>/dev/null | "$NODE" $FLAGS -e '
    let t = ""; process.stdin.on("data", d => t += d).on("end", () => {
      try {
        const state = JSON.parse(t)
        const plugins = (state.plugins || []).filter(function (p) { return p.status !== "active" })
        // A module that failed to import never becomes a plugin (plugins carries only what was built): the load
        // problems in the state are the other half, and the half 0.5.5rc7 tripped on.
        const problems = (state.loadProblems || []).map(function (p) { return p.problem })
        const said = plugins.map(function (p) { return p.id + (p.why ? "（" + p.why + "）" : p.status ? "（" + p.status + "）" : "") })
        if (said.length || problems.length) console.log(said.concat(problems).join("、"))
      } catch {}
    })' 2>/dev/null || true)
  [ -n "$not_loaded" ] && say "WARNING: these modules did not load: $not_loaded — the page's Settings → 模块 shows why, and 'boardlab market update --all' then restarting boardd refreshes a market that changed"
  # The release just installed may have been built earlier than the ones already here: its install time decides.
  touch "$PREFIX/releases/$VERSION-$REV"
  ls -1dt "$PREFIX"/releases/* | grep -vxF "$PREFIX/releases/$VERSION-$REV" | tail -n +3 | xargs -r rm -rf
  say "boardd $VERSION is up: http://127.0.0.1:$PORT/ (on this machine; open it from elsewhere with --host <address> or through a proxy)"
  command -v python3 >/dev/null || say "WARNING: no python3 here: the boardctrl module (board hosts, SDKs) runs the boardctrl CLI with it; install python3"
  command -v ssh >/dev/null || say "WARNING: no ssh client here: boardd reaches board hosts and CLI machines with it; install openssh-client"
  say "next, on the page: Settings → boardctrl 板卡主机 → 添加板卡主机"
else
  ln -sfn "releases/$VERSION-$REV" "$PREFIX/current.new" && mv -Tf "$PREFIX/current.new" "$PREFIX/current"
  say "boardlab $VERSION CLI is in $BIN (add it to PATH); point it at a boardd: boardlab remote set ssh://user@boardd-host"
fi
# The boardlab skill for the AI agents this user has set up (Claude Code, Codex, OpenCode, ...): `boardlab install -g`
# writes it where each reads skills, so every update brings the skill of the release it installs. No agent: nothing.
"$BIN/boardlab" install -g 2>/dev/null | sed 's/^/==> /' || true
