#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")"

PROJECT="ZhangtaoMusic.xcodeproj"
SCHEME="ZhangtaoMusic"
VERSION="1.3.6"
BUILD_DIR="$PWD/build"

if ! command -v xcodebuild >/dev/null 2>&1; then
  echo "没有找到 xcodebuild。请先在 Mac App Store 安装 Xcode，并至少打开一次 Xcode 同意协议。"
  exit 1
fi

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR"

echo "开始构建 iPhone 版（无需登录 Apple ID，仅生成无签名 IPA）…"
xcodebuild \
  -project "$PROJECT" \
  -scheme "$SCHEME" \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath "$BUILD_DIR/DerivedData" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY="" \
  build

APP_PATH="$(find "$BUILD_DIR/DerivedData/Build/Products" -maxdepth 2 -type d -name "ZhangtaoMusic.app" | head -n 1 || true)"
if [ -z "$APP_PATH" ] || [ ! -d "$APP_PATH" ]; then
  echo "构建失败：没有找到 ZhangtaoMusic.app"
  exit 1
fi

PAYLOAD="$BUILD_DIR/Payload"
rm -rf "$PAYLOAD"
mkdir -p "$PAYLOAD"
cp -R "$APP_PATH" "$PAYLOAD/"

IPA="$PWD/ZhangtaoMusic-v${VERSION}-unsigned.ipa"
rm -f "$IPA"
(cd "$BUILD_DIR" && /usr/bin/zip -qry "$IPA" Payload)

echo ""
echo "=============================================="
echo "已生成无签名 IPA：$IPA"
echo "把这个 IPA 文件传到 Windows 电脑，用爱思助手 IPA 签名并用你的 Apple ID 安装。"
echo "=============================================="