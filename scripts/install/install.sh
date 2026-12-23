#!/bin/sh
# Installs plog @VERSION@ as a single program, for Linux and macOS. No Node and no sudo needed.
#
#   PLOG_INSTALL_DIR   where to put it (default: ~/.local/bin)
#
# With Node 22.12 or later you can also: npm i -g @autumnfallenwang/plog
set -eu

version="@VERSION@"
from="${PLOG_DOWNLOAD:-https://github.com/autumnfallenwang/plog/releases/download/v$version}"
dir="${PLOG_INSTALL_DIR:-$HOME/.local/bin}"

stop() {
  echo "plog install: $1" >&2
  exit 1
}

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$2" "$from/$1" || stop "couldn't download $from/$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$2" "$from/$1" || stop "couldn't download $from/$1"
  else
    stop "needs curl or wget"
  fi
}

system() {
  npm="Install it with npm instead: npm i -g @autumnfallenwang/plog"
  case "$(uname -s)" in
    Linux)
      os=linux
      for f in /lib/ld-musl-*; do
        [ ! -e "$f" ] || stop "the Linux program needs glibc, and this system uses musl (Alpine). $npm"
      done
      ;;
    Darwin) os=macos ;;
    *) stop "no program for $(uname -s). $npm" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) cpu=x64 ;;
    aarch64 | arm64) cpu=arm64 ;;
    *) stop "no program for $(uname -m). $npm" ;;
  esac
  # A shell under Rosetta says x86_64 on Apple silicon.
  if [ "$os" = macos ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    cpu=arm64
  fi
}

check_sum() {
  want=$(awk -v f="$1" '$2 == f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$want" ] || stop "SHA256SUMS doesn't name $1"
  if command -v sha256sum >/dev/null 2>&1; then
    got=$(sha256sum "$tmp/$1")
  elif command -v shasum >/dev/null 2>&1; then
    got=$(shasum -a 256 "$tmp/$1")
  else
    stop "needs sha256sum or shasum to check the download"
  fi
  [ "${got%% *}" = "$want" ] || stop "$1 isn't what the release says it is (wrong checksum); nothing was installed"
}

# What the program at $1 is: this plog from somewhere else (npm), or another one. Some Linux
# systems have the log viewer of ppp, also called plog.
what_is() {
  found=$("$1" --version 2>/dev/null </dev/null | head -n 1 || true)
  if printf '%s' "$found" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+\.[0-9]+)?$'; then
    echo "plog $found, installed another way (npm?)"
  else
    echo "another program with the same name"
  fi
}

# Which plog runs from here on.
say_which() {
  other=$(command -v plog 2>/dev/null || true)
  case ":$PATH:" in
    *":$dir:"*)
      if [ "$other" != "$dir/plog" ]; then
        echo
        echo "Careful: \`plog\` still runs $other: $(what_is "$other")."
        echo "Put $dir before it in PATH, in your shell's profile:"
        echo "  export PATH=\"$dir:\$PATH\""
      fi
      ;;
    *)
      echo
      [ -z "$other" ] || echo "Careful: \`plog\` runs $other now: $(what_is "$other")."
      echo "$dir isn't in your PATH yet. Add this to your shell's profile:"
      echo "  export PATH=\"$dir:\$PATH\""
      ;;
  esac
}

main() {
  system
  file="plog-$version-$os-$cpu.tar.gz"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Downloading plog $version for $os-$cpu ..."
  download SHA256SUMS "$tmp/SHA256SUMS"
  download "$file" "$tmp/$file"
  check_sum "$file"
  tar -xzf "$tmp/$file" -C "$tmp" plog
  got=$("$tmp/plog" --version) || stop "the program doesn't start on this system; nothing was installed"
  [ "$got" = "$version" ] || stop "the program says it is $got, not $version; nothing was installed"

  mkdir -p "$dir"
  if [ -e "$dir/plog" ] && ! "$dir/plog" --version 2>/dev/null </dev/null | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+'; then
    stop "$dir/plog is another program. Move it, or choose a folder with PLOG_INSTALL_DIR."
  fi
  # Beside it first, then over it: a running plog keeps its file.
  cp "$tmp/plog" "$dir/.plog-new"
  chmod 755 "$dir/.plog-new"
  mv -f "$dir/.plog-new" "$dir/plog"

  echo "Installed plog $version: $dir/plog"
  say_which
  echo
  echo "Next, in the project where your agent works: plog skill install"
}

main
