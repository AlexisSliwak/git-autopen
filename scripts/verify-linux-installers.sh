#!/usr/bin/env bash
set -euo pipefail
shopt -s failglob

# electron-builder writes package-type after the shared afterPack hook.
# Read it from each finished installer, without installing anything.
# Both channels upgrade and downgrade the same native package.
root='/opt/git-autopen-desktop'
for file in dist/git-autopen-*.deb; do
  echo "Checking DEB runtime dependencies and update format in $file"
  depends=$(dpkg-deb -f "$file" Depends)
  grep -Fw libgbm1 <<< "$depends"
  grep -Fw libasound2 <<< "$depends"
  test "$(dpkg-deb -f "$file" Package)" = git-autopen-desktop
  dpkg-deb --fsys-tarfile "$file" | tar -xOf - ".$root/resources/package-type" | cmp - <(printf deb)
done
for file in dist/git-autopen-*.rpm; do
  echo "Checking RPM runtime dependencies and update format in $file"
  depends=$(rpm -qp --requires "$file")
  grep -Fx 'libgbm.so.1()(64bit)' <<< "$depends"
  grep -Fx 'libasound.so.2()(64bit)' <<< "$depends"
  # Avoid global build ID symlinks that collide with older installations.
  paths=$(rpm -qpl "$file")
  if grep '^/usr/lib/\.build-id/' <<< "$paths"; then
    echo 'RPM build ID links would conflict with older installations.' >&2
    exit 1
  fi
  # RPM only removes empty directories that the package owns.
  test "$(rpm -qp --queryformat '%{NAME}' "$file")" = git-autopen-desktop
  for dir in "$root" "$root/locales" "$root/resources" "$root/resources/engine"; do
    grep -Fx "$dir" <<< "$paths" || { echo "RPM does not own $dir" >&2; exit 1; }
  done
  rpm2cpio "$file" | cpio --quiet -i --to-stdout ".$root/resources/package-type" | cmp - <(printf rpm)
done
