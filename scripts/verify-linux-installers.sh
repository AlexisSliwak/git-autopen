#!/usr/bin/env bash
set -euo pipefail
shopt -s failglob

# electron-builder writes package-type after the shared afterPack hook.
# Read it from each finished installer, without installing anything.
marker='./opt/*/resources/package-type'
for file in dist/git-autopen-*.deb; do
  echo "Checking DEB runtime dependencies and update format in $file"
  depends=$(dpkg-deb -f "$file" Depends)
  grep -Fw libgbm1 <<< "$depends"
  grep -Fw libasound2 <<< "$depends"
  dpkg-deb --fsys-tarfile "$file" | tar -xOf - --wildcards "$marker" | cmp - <(printf deb)
done
for file in dist/git-autopen-*.rpm; do
  echo "Checking RPM runtime dependencies and update format in $file"
  depends=$(rpm -qp --requires "$file")
  grep -Fx 'libgbm.so.1()(64bit)' <<< "$depends"
  grep -Fx 'libasound.so.2()(64bit)' <<< "$depends"
  # The two channels bundle identical Electron binaries at different paths.
  # Global build ID symlinks for those binaries would collide on installation.
  if rpm -qpl "$file" | grep '^/usr/lib/\.build-id/'; then
    echo 'RPM build ID links would prevent installing both channels.' >&2
    exit 1
  fi
  rpm2cpio "$file" | cpio --quiet -i --to-stdout "$marker" | cmp - <(printf rpm)
done
