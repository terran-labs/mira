# Every test reads this first. `mktemp -d` of macOS makes its folder in the system's temp folder, whatever TMPDIR says. On Nexus that is outside our
# home, and 37 GiB of tests had piled up there by 25 December 2026. So a test gets its folders in $NEXUS_OUT, or in $TMPDIR when it runs by hand, and
# they go when it ends. NEXUS_KEEP_TEST=1 leaves them, to look into one that failed. The name is read only: a test cannot turn it to another folder.
NEXUS_TEST_FOLDER="$(command mktemp -d "${NEXUS_OUT:-${TMPDIR:-/tmp}}/nexus-test.XXXXXX")" && NEXUS_TEST_FOLDER="$(cd "$NEXUS_TEST_FOLDER" && pwd -P)" && mkdir "$NEXUS_TEST_FOLDER/t.noindex" || exit 1; readonly NEXUS_TEST_FOLDER
# Spotlight reads nothing below a folder of such a name. In any other it opens a fresh picture for a moment, and the cleaning then leaves it for its next
# run, as it should: that made one step in thirty fail on 27 December 2026.
# NEXUS_TEST_LINK=1 gives each test its folders as links to the real ones, as our home folder on Nexus is one.
mktemp() {
  [ "$*" = -d ] || { command mktemp "$@"; return; }
  local d; d="$(command mktemp -d "$NEXUS_TEST_FOLDER/t.noindex/XXXXXX")" || return
  if [ "${NEXUS_TEST_LINK:-}" = 1 ]; then ln -s "$d" "$d.home" && echo "$d.home"; else echo "$d"; fi
}
nexus_test_folder_goes() {
  [ "${NEXUS_KEEP_TEST:-}" != 1 ] || { echo "its folders stay in $NEXUS_TEST_FOLDER"; return; }
  cd /  # a test may stand in a folder that it has removed itself, and there rm removes nothing
  # Neither of these follows a link. What a test had locked or shut is opened first.
  chflags -R nouchg "$NEXUS_TEST_FOLDER" 2>/dev/null; find "$NEXUS_TEST_FOLDER" -type d ! -perm -700 -exec chmod u+rwx {} \; 2>/dev/null
  rm -rf "$NEXUS_TEST_FOLDER"
}
trap nexus_test_folder_goes EXIT
