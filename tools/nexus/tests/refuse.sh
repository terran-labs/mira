: "${TOP:?run it with all.sh}" "${NEW:?run it with all.sh}"  # without them it would write at the root of the disk, and its git commands would reach the clone
# uses the real clone and Node read only, and a queue folder of its own
REAL=$HOME; H=$(mktemp -d "$TOP/ref.XXXX") || exit 1; mkdir -p $H/mira-queue; ln -s $REAL/mira $H/mira; ln -s $REAL/toolchains $H/toolchains; export HOME=$H; C=031574f57
echo '{"file": "x.tgz", "by": "thread-one", "sha256": "0", "size": 1, "at": 1, "why": "a list has to be there"}' > $H/mira-queue/keep.jsonl
echo 'const a = 1; console.log(a)' > $H/good.mjs; echo 'const a = ;' > $H/bad.mjs
python3 -I $NEW add suite $C extra; echo "suite with extra: rc=$?"
python3 -I $NEW add suite $C; echo "suite: rc=$?"
python3 -I $NEW add capture $C bad --with $H/bad.mjs -- 'node tools/bad.mjs' 2>&1 | head -3; ls $H/mira-queue/waiting | grep -c capture
python3 -I $NEW add capture $C good --with $H/good.mjs -- 'node tools/good.mjs'; echo "good: rc=$?"
