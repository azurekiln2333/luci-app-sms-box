include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-sms-inbox
PKG_VERSION:=1.0.0
LUCI_NAME:=luci-app-sms-inbox
PKG_RELEASE:=3
PKG_LICENSE:=MIT

LUCI_TITLE:=Persistent SMS inbox, sending and SMTP forwarding
LUCI_DEPENDS:=+luci-base +rpcd +wwand +python3 +ca-bundle
LUCI_PKGARCH:=all

# Set modes in the build tree too: image/offline installations do not execute
# the live-target postinst branch, and Windows checkouts do not retain +x.
define Build/Prepare/luci-app-sms-inbox
	chmod 700 $(PKG_BUILD_DIR)/root/etc/sms-inbox
	chmod 600 $(PKG_BUILD_DIR)/root/etc/sms-inbox/config.json
	chmod 755 $(PKG_BUILD_DIR)/root/etc/init.d/sms-inbox $(PKG_BUILD_DIR)/root/usr/libexec/rpcd/luci.sms
endef

define Package/luci-app-sms-inbox/conffiles
/etc/sms-inbox/config.json
endef

define Package/luci-app-sms-inbox/postinst
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	chmod 700 /etc/sms-inbox
	chmod 600 /etc/sms-inbox/config.json
	chmod 755 /etc/init.d/sms-inbox /usr/libexec/rpcd/luci.sms
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
	/etc/init.d/sms-inbox enable
	/etc/init.d/sms-inbox restart
	/etc/init.d/rpcd restart
fi
exit 0
endef

define Package/luci-app-sms-inbox/prerm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ]; then
	/etc/init.d/sms-inbox stop 2>/dev/null || true
	if [ "$${PKG_UPGRADE}" != "1" ]; then
		/etc/init.d/sms-inbox disable 2>/dev/null || true
	fi
fi
exit 0
endef

define Package/luci-app-sms-inbox/postrm
#!/bin/sh
if [ -z "$${IPKG_INSTROOT}" ] && [ "$${PKG_UPGRADE}" != "1" ]; then
	rm -f /tmp/luci-indexcache /tmp/luci-indexcache.*
	/etc/init.d/rpcd restart
fi
exit 0
endef

include $(TOPDIR)/feeds/luci/luci.mk
