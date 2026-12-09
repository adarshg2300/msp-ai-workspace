#!/usr/bin/env bash
# =============================================================================
# MSP AI WORKSPACE — One-Command Free Kubernetes Deployment (kind / k3s / minikube)
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="$PWD/.tools/bin:$PATH"

if ! command -v kubectl >/dev/null 2>&1; then
  echo "❌ kubectl not found. Run: npm run k8s:install-tools"
  exit 1
fi

echo "🏗️  1/5 Ensuring optimized Docker image (msp-ai-workspace:latest)..."
if ! docker image inspect msp-ai-workspace:latest >/dev/null 2>&1 || [ "${REBUILD:-false}" = "true" ]; then
  docker build -t msp-ai-workspace:latest .
fi

# Auto-create local kind cluster if no cluster is configured yet
if command -v kind >/dev/null 2>&1; then
  if ! kind get clusters 2>/dev/null | grep -q .; then
    echo "☸️  2/5 Creating free local Kubernetes cluster (kind: msp-local)..."
    kind create cluster --name msp-local
  fi
  CLUSTER=$(kind get clusters | head -n 1)
  echo "📦 2/5 Loading local msp-ai-workspace:latest image into kind cluster: $CLUSTER (zero registry cost!)"
  kind load docker-image msp-ai-workspace:latest --name "$CLUSTER"
elif command -v minikube >/dev/null 2>&1 && minikube status >/dev/null 2>&1; then
  echo "📦 2/5 Loading image into minikube..."
  minikube image load msp-ai-workspace:latest
else
  echo "ℹ️  2/5 Using current kubeconfig context ($(kubectl config current-context))"
fi

echo "☸️  3/5 Applying Kubernetes manifests (k8s/kustomization.yaml)..."
kubectl apply -k k8s/

echo "⏳ 4/5 Waiting for PostgreSQL & Backend pods to become Ready..."
kubectl -n msp-ai-workspace rollout status statefulset/msp-postgres --timeout=180s
kubectl -n msp-ai-workspace rollout status deployment/msp-backend --timeout=180s

echo "🐘 5/5 Applying PostgreSQL schema & seed inside msp-postgres-0..."
kubectl -n msp-ai-workspace exec -i msp-postgres-0 -- psql -U msp_admin -d msp_workspace < backend/db/migrations/001_initial_schema.sql >/dev/null
kubectl -n msp-ai-workspace exec -i msp-postgres-0 -- psql -U msp_admin -d msp_workspace < backend/db/migrations/002_configurable_project_branches.sql >/dev/null
kubectl -n msp-ai-workspace exec -i msp-postgres-0 -- psql -U msp_admin -d msp_workspace < backend/db/seed/001_seed.sql >/dev/null

echo ""
echo "✅ Kubernetes deployment is 100% READY!"
kubectl -n msp-ai-workspace get pods,svc,hpa
echo ""
echo "   Access Kubernetes backend locally:"
echo "     .tools/bin/kubectl -n msp-ai-workspace port-forward svc/msp-backend 3002:80"
