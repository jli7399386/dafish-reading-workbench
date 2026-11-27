#!/system/bin/sh
# 大肥鱼书房 · 构建脚本
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
VERSION="10.10"
OUTNAME="大肥鱼看书图文工作台手机版-v${VERSION}.apk"
OUT="$SRC/build"
KEYDIR="$(dirname "$SRC")"
DIST="$(dirname "$KEYDIR")"

AAPT="$(command -v aapt)"
ZIPALIGN="$(command -v zipalign)"
APKSIGNER="$(command -v apksigner)"
D8="$(command -v d8)"
JAVAC="$(command -v javac)"
AJAR="${HOME:-/data/user/0/app.dsh.mobile/files/dsh-home}/android.jar"

[ -f "$AJAR" ] || { echo "找不到 android.jar: $AJAR"; exit 1; }

# [0/7] 打包前自检 —— 不过就不许打包。
# 这个项目出过的错全是「改完没验证就打包」：语法错、Java 编译错、
# 改了 HTML 忘改 JS、版本号忘了同步、临时测试文件混进 APK。
echo "[0/7] 自检"
if ! node "$KEYDIR/自检.mjs"; then
  echo ""
  echo "自检未通过，已中止。修完再跑 sh build.sh。"
  exit 1
fi
echo ""

rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/dex"

echo "[1/7] javac"
"$JAVAC" -source 8 -target 8 -bootclasspath "$AJAR" -classpath "$AJAR" \
  -d "$OUT/classes" "$SRC"/java/com/dafish/study/*.java 2>&1 | grep -v "bootstrap class path" || true

echo "[2/7] d8"
"$D8" --release --min-api 23 --lib "$AJAR" --output "$OUT/dex" \
  $(find "$OUT/classes" -name "*.class")

echo "[3/7] aapt package"
"$AAPT" package -f -M "$SRC/AndroidManifest.xml" -S "$SRC/res" -A "$SRC/assets" \
  -I /system/framework/framework-res.apk -F "$OUT/app-unsigned.apk"

echo "[4/7] classes.dex"
( cd "$OUT/dex" && zip -q -j "$OUT/app-unsigned.apk" classes.dex )

echo "[5/7] zipalign"
"$ZIPALIGN" -f 4 "$OUT/app-unsigned.apk" "$OUT/app-aligned.apk"

echo "[6/7] 签名"
# 签名密钥和密码都不随仓库分发。
#   KS=/path/to/your.keystore DAFISH_KS_PASS=密码 sh build.sh
# 或者把密码写进 src/.kspass（已在 .gitignore 里排除）。
[ -n "$KS" ] && [ -f "$KS" ] || {
  for c in "$SRC"/*.keystore "$SRC"/../*.keystore; do
    [ -f "$c" ] && { KS="$c"; break; }
  done
}
[ -n "$DAFISH_KS_PASS" ] || {
  for f in "$SRC/.kspass" "$SRC/../.kspass"; do
    [ -f "$f" ] && { DAFISH_KS_PASS="$(cat "$f")"; break; }
  done
}
if [ -z "$KS" ] || [ ! -f "$KS" ] || [ -z "$DAFISH_KS_PASS" ]; then
  cp -f "$OUT/app-aligned.apk" "$DIST/${OUTNAME%.apk}-unsigned.apk"
  echo "没有签名密钥或密码，只产出未签名包（仅供检查编译）：$DIST/${OUTNAME%.apk}-unsigned.apk"
  echo "打正式包：KS=/path/your.keystore DAFISH_KS_PASS=密码 sh build.sh"
  exit 0
fi
"$APKSIGNER" sign --ks "$KS" --ks-pass "pass:$DAFISH_KS_PASS" --key-pass "pass:$DAFISH_KS_PASS" \
  --out "$OUT/$OUTNAME" "$OUT/app-aligned.apk"

cp -f "$OUT/$OUTNAME" "$DIST/$OUTNAME"

# [7/7] 打包后校验：确认 APK 里的 assets 就是刚改的那份
# （以前出过「改了源码、装上去还是旧的」，因为打的是别处的旧文件）
echo "[7/7] 校验 APK 内容"
CHK="$OUT/chk"
rm -rf "$CHK"; mkdir -p "$CHK"
unzip -o -q "$DIST/$OUTNAME" 'assets/*' -d "$CHK"
BAD=""
for f in app.js style.css index.html; do
  a="$(md5sum "$SRC/assets/$f" | cut -d' ' -f1)"
  b="$(md5sum "$CHK/assets/$f" | cut -d' ' -f1)"
  [ "$a" = "$b" ] || BAD="$BAD $f"
done
# 临时文件不许进包
JUNK="$(ls "$CHK/assets/" | grep -E '^_t_|\.bak$' || true)"
if [ -n "$BAD" ]; then echo "APK 里的 assets 与源码不一致:$BAD"; exit 1; fi
if [ -n "$JUNK" ]; then echo "APK 里混进了临时文件: $JUNK"; exit 1; fi

echo "完成: $DIST/$OUTNAME  $(stat -c %s "$DIST/$OUTNAME") bytes（assets 已校对一致）"
