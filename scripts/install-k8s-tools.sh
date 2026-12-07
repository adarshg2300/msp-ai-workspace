#!/usr/bin/env bash
# Installs kubectl and kind locally into .tools/bin (no sudo required!)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .tools/bin

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64)  K_ARCH="amd64" ;;
  aarch64|arm64) K_ARCH="arm64" ;;
  *) echo "Unsupported arch: $ARCH"; exit 1 ;;
esac

if [ ! -x .tools/bin/kubectl ]; then
  echo "⬇️  Downloading kubectl (linux/${K_ARCH})..."
  KUBECTL_VER="$(curl -fsSL https://dl.k8s.io/release/stable.txt)"
  curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VER}/bin/linux/${K_ARCH}/kubectl" -o .tools/bin/kubectl
  chmod +x .tools/bin/kubectl
fi

if [ ! -x .tools/bin/kind ]; then
  echo "⬇️  Downloading kind v0.26.0 (linux/${K_ARCH})..."
  curl -fsSL "https://kind.sigs.k8s.io/dl/v0.26.0/kind-linux-${K_ARCH}" -o .tools/bin/kind
  chmod +x .tools/bin/kind
fi

echo "✅ Local Kubernetes CLI ready:"
.tools/bin/kubectl version --client --output=yaml | head -n 6 || true
.tools/bin/kind version
