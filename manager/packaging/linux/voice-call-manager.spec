Name:           voice-call-manager
Version:        %{voice_version}
Release:        %{voice_release}
Summary:        Native host manager for Voice Call MCP
License:        MIT
URL:            https://github.com/ByronTudhope/voice-call-mcp
Source0:        payload.tar.gz
Requires:       ca-certificates, systemd
Recommends:     zenity, jq, xdg-utils, polkit

%description
Install and manage the Voice Call MCP phone service and open its dashboard.

%prep
%build

%install
mkdir -p "%{buildroot}"
tar -xzf "%{SOURCE0}" -C "%{buildroot}"

%preun
if [ "$1" -eq 0 ]; then
    /usr/lib/voice-call-mcp/package-lifecycle before-remove
else
    /usr/lib/voice-call-mcp/package-lifecycle before-upgrade
fi

%posttrans
/usr/lib/voice-call-mcp/package-lifecycle after-upgrade

%files
%license /usr/share/doc/voice-call-manager/LICENSE
/usr/bin/voice-call-manager
/usr/bin/voice-call-mcp
%dir /usr/lib/voice-call-mcp
/usr/lib/voice-call-mcp/voice-call-manager
/usr/lib/voice-call-mcp/package-lifecycle
/usr/lib/systemd/user/voice-call-manager.service
/usr/share/applications/voice-call-mcp.desktop
