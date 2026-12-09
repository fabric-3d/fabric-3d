# SPDX-License-Identifier: GPL-2.0-or-later
if(NOT EXISTS "${FABRIC_SPARKLE_ROOT}/Sparkle.framework/Versions/B/Sparkle")
  message(FATAL_ERROR "Set FABRIC_SPARKLE_ROOT to the verified Sparkle 2.10.1 SDK")
endif()
file(READ "${FABRIC_SPARKLE_ROOT}/Sparkle.framework/Resources/Info.plist" _fabric_sparkle_plist)
if(NOT _fabric_sparkle_plist MATCHES "<string>2\\.10\\.1</string>")
  message(FATAL_ERROR "This release integration requires the reviewed Sparkle 2.10.1 SDK")
endif()
if(NOT FABRIC_UPDATE_FEED_URL MATCHES "^https://[A-Za-z0-9.-]+/[A-Za-z0-9/_.-]+\\.xml$")
  message(FATAL_ERROR "FABRIC_UPDATE_FEED_URL must be a public HTTPS XML URL without credentials or query parameters")
endif()
string(LENGTH "${FABRIC_UPDATE_PUBLIC_KEY}" _fabric_key_length)
if(NOT _fabric_key_length EQUAL 44 OR NOT FABRIC_UPDATE_PUBLIC_KEY MATCHES "^[A-Za-z0-9+/]+=$")
  message(FATAL_ERROR "FABRIC_UPDATE_PUBLIC_KEY must encode a 32-byte Ed25519 public key")
endif()
if(NOT FABRIC_BUILD_VERSION MATCHES "^[0-9]+$")
  message(FATAL_ERROR "Set FABRIC_BUILD_VERSION to a unique increasing numeric build number")
endif()
# The public key is safe to commit. The private signing key stays in Keychain.
set(FABRIC_UPDATER_PLIST "
  <key>SUFeedURL</key><string>${FABRIC_UPDATE_FEED_URL}</string>
  <key>SUPublicEDKey</key><string>${FABRIC_UPDATE_PUBLIC_KEY}</string>
  <key>SUEnableAutomaticChecks</key><true/>
  <key>SUAutomaticallyUpdate</key><true/>
  <key>SUAllowsAutomaticUpdates</key><true/>
  <key>SUScheduledCheckInterval</key><integer>21600</integer>
  <key>SUEnableSystemProfiling</key><false/>
  <key>SUVerifyUpdateBeforeExtraction</key><true/>
  <key>SURequireSignedFeed</key><true/>
  <key>SUEnableJavaScript</key><false/>
")
