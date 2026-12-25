#!/bin/sh
binary='/opt/${sanitizedProductName}/${executable}'
# RPM registers the replacement before running the old package's removal
# script. A reinstall reuses this path, but older builds used a different one.
if [ "$1" != 0 ] && [ -e "$binary" ]; then
  exit 0
fi

if command -v update-alternatives >/dev/null 2>&1; then
  update-alternatives --remove '${executable}' "$binary"
elif [ "$(readlink '/usr/bin/${executable}')" = "$binary" ]; then
  rm -f '/usr/bin/${executable}'
fi

profile='/etc/apparmor.d/${executable}'
if [ "$1" = 0 ] && [ -f "$profile" ]; then
  if apparmor_status --enabled >/dev/null 2>&1 &&
     ! ischroot 2>/dev/null && command -v apparmor_parser >/dev/null 2>&1; then
    apparmor_parser --remove "$profile" || true
  fi
  rm -f "$profile"
fi
