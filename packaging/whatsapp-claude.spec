%global debug_package %{nil}
# Las dependencias de Node van incluidas (vendored) en node_modules: no se analizan.
%global __requires_exclude_from ^%{_prefix}/lib/%{name}/node_modules/.*$
%global __provides_exclude_from ^%{_prefix}/lib/%{name}/node_modules/.*$
%global __brp_mangle_shebangs_exclude_from ^%{_prefix}/lib/%{name}/node_modules/.*$
%{!?_unitdir: %global _unitdir /usr/lib/systemd/system}
%{!?_sysusersdir: %global _sysusersdir /usr/lib/sysusers.d}

Name:           whatsapp-claude
Version:        0.1.0
Release:        1%{?dist}
Summary:        Conecta Claude con una cuenta personal de WhatsApp mediante un servidor MCP
License:        MIT
URL:            https://github.com/juancarloslin/whatsapp-claude
Source0:        %{name}-%{version}.tar.gz
BuildArch:      noarch

Requires:       nodejs >= 1:22.13
Requires:       systemd
Requires(pre):  shadow-utils
Requires(post): coreutils
Requires(post): sed

%description
Servicio systemd que se vincula a una cuenta personal de WhatsApp como
"dispositivo vinculado" (WhatsApp Web, librería Baileys), guarda chats,
contactos y mensajes en SQLite local, y los expone a Claude (Claude Code,
Claude Desktop) como servidor MCP por HTTP con autenticación Bearer.

%prep
%setup -q

%build
# Nada que compilar: JavaScript puro con dependencias incluidas.

%install
install -d %{buildroot}%{_prefix}/lib/%{name}
cp -a bin src node_modules package.json %{buildroot}%{_prefix}/lib/%{name}/
install -Dm0755 packaging/whatsapp-claude.wrapper %{buildroot}%{_bindir}/whatsapp-claude
install -Dm0644 packaging/whatsapp-claude.service %{buildroot}%{_unitdir}/whatsapp-claude.service
install -Dm0644 packaging/whatsapp-claude.sysusers %{buildroot}%{_sysusersdir}/whatsapp-claude.conf
install -Dm0640 packaging/config.env %{buildroot}%{_sysconfdir}/whatsapp-claude/config.env
install -d -m0700 %{buildroot}/var/lib/whatsapp-claude

%pre
getent group whatsapp-claude >/dev/null || groupadd -r whatsapp-claude
getent passwd whatsapp-claude >/dev/null || \
  useradd -r -g whatsapp-claude -d /var/lib/whatsapp-claude -s /sbin/nologin \
  -c "whatsapp-claude MCP service" whatsapp-claude
exit 0

%post
CONF=%{_sysconfdir}/whatsapp-claude/config.env
if grep -q '^WA_MCP_TOKEN=$' "$CONF" 2>/dev/null; then
  TOKEN=$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  sed -i "s/^WA_MCP_TOKEN=$/WA_MCP_TOKEN=${TOKEN}/" "$CONF"
fi
chown root:whatsapp-claude "$CONF" && chmod 0640 "$CONF"
systemctl daemon-reload >/dev/null 2>&1 || :
if [ $1 -eq 1 ]; then
  echo "whatsapp-claude instalado. Siguientes pasos:"
  echo "  sudo systemctl enable --now whatsapp-claude"
  echo "  sudo whatsapp-claude qr            # vincular el teléfono"
  echo "  sudo whatsapp-claude claude-config # configuración para Claude"
fi

%preun
if [ $1 -eq 0 ]; then
  systemctl disable --now whatsapp-claude.service >/dev/null 2>&1 || :
fi

%postun
systemctl daemon-reload >/dev/null 2>&1 || :
if [ $1 -ge 1 ]; then
  systemctl try-restart whatsapp-claude.service >/dev/null 2>&1 || :
fi

%files
%license LICENSE
%doc README.md
%{_bindir}/whatsapp-claude
%{_prefix}/lib/%{name}
%{_unitdir}/whatsapp-claude.service
%{_sysusersdir}/whatsapp-claude.conf
%dir %attr(0750,root,whatsapp-claude) %{_sysconfdir}/whatsapp-claude
%config(noreplace) %attr(0640,root,whatsapp-claude) %{_sysconfdir}/whatsapp-claude/config.env
%dir %attr(0700,whatsapp-claude,whatsapp-claude) /var/lib/whatsapp-claude

%changelog
* Fri Dec 18 2026 Juan Carlos Lin <juancarlos.lin@monalisa.com.py> - 0.1.0-1
- Versión inicial: vinculación por QR o código, almacén SQLite, servidor MCP HTTP
