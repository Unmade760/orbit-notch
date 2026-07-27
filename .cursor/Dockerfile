# Cloud Agent environment for the "dynamic-bar" GNOME Shell extension.
#
# The extension targets GNOME Shell 49/50 (see metadata.json). Ubuntu 26.04 LTS
# ships GNOME Shell 50, so the extension can be loaded/tested against its real
# target APIs (no extension-version-validation workaround needed).
#
# Build/run happens headlessly via tools/dev-nested-shell.sh, which starts a
# virtual X display and a mocked logind (no systemd in the container).
FROM ubuntu:26.04

ENV DEBIAN_FRONTEND=noninteractive

# git + sudo are required by Cloud Agents (the agent runs `git clone` and needs
# passwordless sudo). The rest is the GNOME Shell 50 runtime plus the headless
# test harness dependencies (Xvfb, mocked logind, screenshot/video capture).
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        git \
        sudo \
        gnome-shell \
        gjs \
        gnome-shell-extension-prefs \
        gsettings-desktop-schemas \
        dbus-x11 \
        python3-dbusmock \
        xvfb \
        ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# Use the always-available built-in C.UTF-8 locale (GNOME Shell / gjs need a
# UTF-8 locale). Avoids the `locales` package whose postinst is flaky in
# non-interactive container builds.
ENV LANG=C.UTF-8 LC_ALL=C.UTF-8

# The stock ubuntu:26.04 image ships a non-root `ubuntu` user (uid 1000);
# grant it passwordless sudo so the Cloud Agent can operate as expected.
RUN if id ubuntu >/dev/null 2>&1; then \
        echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/ubuntu && \
        chmod 0440 /etc/sudoers.d/ubuntu ; \
    fi
