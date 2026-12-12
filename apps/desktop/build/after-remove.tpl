#!/bin/bash

# Runs after the old package's files are gone. On an upgrade the new files are already in place
# (dpkg "upgrade", rpm $1=1, pacman post_remove of the old version), so only a real removal cleans up.
if [ ! -e '/opt/${sanitizedProductName}/${executable}' ]; then
    # Delete the link to the binary
    # update-alternatives --remove <name> <path>: 'path' must be the registered alternative binary,
    # not the generic symlink — see https://man7.org/linux/man-pages/man1/update-alternatives.1.html
    if type update-alternatives >/dev/null 2>&1; then
        update-alternatives --remove '${executable}' '/opt/${sanitizedProductName}/${executable}'
    else
        rm -f '/usr/bin/${executable}'
    fi

    APPARMOR_PROFILE_DEST='/etc/apparmor.d/${executable}'

    # Remove and unload apparmor profile.
    if [ -f "$APPARMOR_PROFILE_DEST" ]; then
      # Unload the profile from the running kernel before deleting the file so the
      # policy is not left enforced until the next reboot.  Mirror the chroot guard
      # used in the after-install script — live AppArmor operations are not
      # meaningful inside a chroot.
      # https://wiki.debian.org/AppArmor/HowToUse
      if apparmor_status --enabled > /dev/null 2>&1; then
        if ! { [ -x '/usr/bin/ischroot' ] && /usr/bin/ischroot; } && hash apparmor_parser 2>/dev/null; then
          apparmor_parser --remove "$APPARMOR_PROFILE_DEST" || true
        fi
      fi
      rm -f "$APPARMOR_PROFILE_DEST"
    fi
    if grep -q '# MeshDrop phone sign-in$' /etc/pam.d/gdm-password 2>/dev/null; then
        sed -i '/^auth substack common-auth # MeshDrop phone sign-in$/s/.*/@include common-auth/; /^auth .* # MeshDrop phone sign-in$/d' /etc/pam.d/gdm-password
    fi
    if [ -f /etc/systemd/system/meshdrop-phone-login.service ]; then
        systemctl disable --now meshdrop-phone-login.service >/dev/null 2>&1 || true
        rm -f /etc/systemd/system/meshdrop-phone-login.service
        systemctl daemon-reload >/dev/null 2>&1 || true
    fi
    rm -f /etc/systemd/user/org.gnome.Shell@gdm.service.d/60-meshdrop-phone.conf
    rm -f '/usr/bin/meshdrop'
    # the camera setup; a loaded module stays until the next restart (an app may be showing it)
    rm -f /etc/modprobe.d/meshdrop-camera.conf /etc/modules-load.d/meshdrop-camera.conf
fi
