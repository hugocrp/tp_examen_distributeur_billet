#!/usr/bin/env bash
# Build de la fonction, publication de l'image (OpenFaaS CE n'accepte que des
# images publiques : l'image ne contient que le code, les secrets sont montés
# à l'exécution depuis le secret Kubernetes `ticket-secrets`), déploiement.
# Prérequis : `docker login` sur le registre de REGISTRY_USER.
set -euo pipefail
cd "$(dirname "$0")"

export REGISTRY_USER="${REGISTRY_USER:-hcrepin}"

[ -d template/node22 ] || faas-cli template store pull node22
faas-cli build -f stack.yml
faas-cli push -f stack.yml

# Mot de passe admin OpenFaaS : lu dans le secret Kubernetes, passé par stdin.
kubectl -n openfaas get secret basic-auth -o jsonpath='{.data.basic-auth-password}' \
  | base64 --decode | faas-cli login --username admin --password-stdin --gateway http://127.0.0.1:8080

faas-cli deploy -f stack.yml
kubectl -n openfaas-fn rollout status deploy/generate-ticket --timeout=120s
