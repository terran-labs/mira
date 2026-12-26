# Every test reads this first. `mktemp -d` of macOS makes its folder in the system's temp folder, whatever TMPDIR says. On Nexus that is outside our
# home, and 37 GiB of tests had piled up there by 25 December 2026. So a test gets its folders in $NEXUS_OUT, or in $TMPDIR when it runs by hand, and
# they go when it ends. NEXUS_KEEP_TEST=1 leaves them, to look into one that failed. The name is read only: a test cannot turn it to another folder.
NEXUS_TEST_FOLDER="$(command mktemp -d "${NEXUS_OUT:-${TMPDIR:-/tmp}}/nexus-test.XXXXXX")" || exit 1; readonly NEXUS_TEST_FOLDER
mktemp() { if [ "$*" = -d ]; then command mktemp -d "$NEXUS_TEST_FOLDER/XXXXXX"; else command mktemp "$@"; fi; }
nexus_test_folder_goes() {
  [ "${NEXUS_KEEP_TEST:-}" != 1 ] || { echo "its folders stay in $NEXUS_TEST_FOLDER"; return; }
  cd /  # a test may stand in a folder that it has removed itself, and there rm removes nothing
  # Neither of these follows a link. What a test had locked or shut is opened first.
  chflags -R nouchg "$NEXUS_TEST_FOLDER" 2>/dev/null; find "$NEXUS_TEST_FOLDER" -type d ! -perm -700 -exec chmod u+rwx {} \; 2>/dev/null
  rm -rf "$NEXUS_TEST_FOLDER"
}
trap nexus_test_folder_goes EXIT
