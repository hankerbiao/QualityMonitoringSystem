#!/usr/bin/env bash

set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REMOTE_HOST="${DEPLOY_HOST:-10.17.150.235}"
REMOTE_USER="${DEPLOY_USER:-root}"
REMOTE_DIR="${DEPLOY_DIR:-/data/QualityMonitoringSystem}"
HTTP_PROXY_URL="${DEPLOY_HTTP_PROXY:-http://10.2.48.250:7897}"
SOCKS_PROXY_URL="${DEPLOY_SOCKS_PROXY:-socks5://10.2.48.250:7897}"

info() { printf '[deploy] %s\n' "$*"; }
fail() { printf '[deploy] ERROR: %s\n' "$*" >&2; exit 1; }

DEPLOY_TARGET="${DEPLOY_TARGET:-all}"
if [[ $# -gt 1 ]]; then
  fail "Usage: $0 [all|frontend|backend|--frontend-only|--backend-only]"
elif [[ $# -eq 1 ]]; then
  case "$1" in
    all) DEPLOY_TARGET="all" ;;
    frontend|--frontend-only) DEPLOY_TARGET="frontend" ;;
    backend|--backend-only) DEPLOY_TARGET="backend" ;;
    *) fail "Unknown target '$1'. Usage: $0 [all|frontend|backend|--frontend-only|--backend-only]" ;;
  esac
fi

command -v git >/dev/null 2>&1 || fail "git is required"
command -v sshpass >/dev/null 2>&1 || fail "sshpass is required for password-based SSH"

cd "$SCRIPT_DIR"
[[ -z "$(git status --porcelain --untracked-files=all)" ]] \
  || fail "Local worktree is not clean. Commit intended changes before deploying."

branch="$(git branch --show-current)"
[[ -n "$branch" ]] || fail "Detached HEAD; switch to a branch before deploying."
info "Pushing branch ${branch} to origin"
deploy_commit="$(git rev-parse HEAD)"
git push origin "$deploy_commit:refs/heads/$branch"

export SSHPASS="${DEPLOY_SSH_PASSWORD:-test123}"
unset DEPLOY_SSH_PASSWORD

printf -v remote_command 'APP_DIR=%q HTTP_PROXY_URL=%q SOCKS_PROXY_URL=%q DEPLOY_BRANCH=%q DEPLOY_COMMIT=%q DEPLOY_TARGET=%q bash -s' \
  "$REMOTE_DIR" "$HTTP_PROXY_URL" "$SOCKS_PROXY_URL" "$branch" "$deploy_commit" "$DEPLOY_TARGET"

info "Deploying (${DEPLOY_TARGET}) on ${REMOTE_HOST}:${REMOTE_DIR}"
sshpass -e ssh \
  -o ConnectTimeout=15 \
  -o StrictHostKeyChecking=accept-new \
  "${REMOTE_USER}@${REMOTE_HOST}" \
  "$remote_command" <<'REMOTE_SCRIPT'
set -Eeuo pipefail

export http_proxy="$HTTP_PROXY_URL"
export https_proxy="$HTTP_PROXY_URL"
export all_proxy="$SOCKS_PROXY_URL"
export HTTP_PROXY="$http_proxy"
export HTTPS_PROXY="$https_proxy"
export ALL_PROXY="$all_proxy"
export no_proxy="${no_proxy:-localhost,127.0.0.1,10.17.0.0/16}"
export NO_PROXY="$no_proxy"
export BUILD_HTTP_PROXY="$http_proxy"
export BUILD_HTTPS_PROXY="$https_proxy"
export GIT_TERMINAL_PROMPT=0

cd "$APP_DIR"
[[ -d .git ]] || { printf '[deploy] ERROR: not a Git checkout: %s\n' "$APP_DIR" >&2; exit 1; }
[[ -f docker/compose.yaml ]] || { printf '[deploy] ERROR: Docker Compose file not found\n' >&2; exit 1; }
[[ -f docker/.env ]] || { printf '[deploy] ERROR: docker/.env is missing; configure production settings first\n' >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { printf '[deploy] ERROR: docker is not installed\n' >&2; exit 1; }
docker compose version >/dev/null

[[ "$(git branch --show-current)" == "$DEPLOY_BRANCH" ]] \
  || { printf '[deploy] ERROR: remote branch must be %s\n' "$DEPLOY_BRANCH" >&2; exit 1; }
git -c http.proxy="$HTTP_PROXY_URL" fetch origin "refs/heads/$DEPLOY_BRANCH"
[[ "$(git rev-parse FETCH_HEAD)" == "$DEPLOY_COMMIT" ]] \
  || { printf '[deploy] ERROR: branch changed after push; run deployment again\n' >&2; exit 1; }
incoming_paths="$(git diff --name-only HEAD "$DEPLOY_COMMIT")"
while IFS= read -r status_line; do
  [[ -n "$status_line" ]] || continue
  path="${status_line:3}"
  case "$path" in
    docker/.env|docker/compose.yaml)
      if grep -Fxq "$path" <<< "$incoming_paths"; then
        printf '[deploy] ERROR: remote configuration conflicts with incoming change: %s\n' "$path" >&2
        exit 1
      fi
      printf '[deploy] Preserving remote configuration: %s\n' "$path"
      ;;
    *)
      printf '[deploy] ERROR: unexpected remote worktree change: %s\n' "$path" >&2
      exit 1
      ;;
  esac
done < <(git status --porcelain=v1 --untracked-files=all)

printf '[deploy] Updating to commit %s\n' "$DEPLOY_COMMIT"
git merge --ff-only "$DEPLOY_COMMIT"
[[ "$(git rev-parse HEAD)" == "$DEPLOY_COMMIT" ]] \
  || { printf '[deploy] ERROR: remote HEAD differs from deployment commit\n' >&2; exit 1; }

printf '[deploy] Validating Compose configuration\n'
docker compose -f docker/compose.yaml config --quiet

printf '[deploy] Building and starting Docker services (%s)\n' "$DEPLOY_TARGET"
case "$DEPLOY_TARGET" in
  frontend)
    docker compose -f docker/compose.yaml up -d --build --no-deps frontend
    check_services=(frontend)
    ;;
  backend)
    docker compose -f docker/compose.yaml up -d --build --no-deps backend
    check_services=(backend)
    ;;
  *)
    docker compose -f docker/compose.yaml up -d --build
    check_services=(backend frontend)
    ;;
esac

containers=()
for svc in "${check_services[@]}"; do
  cid="$(docker compose -f docker/compose.yaml ps -q "$svc")"
  [[ -n "$cid" ]] || { printf '[deploy] ERROR: expected %s container was not created\n' "$svc" >&2; exit 1; }
  containers+=("$cid")
done

healthy=false
for attempt in $(seq 1 60); do
  all_healthy=true
  for cid in "${containers[@]}"; do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$cid" 2>/dev/null || true)"
    if [[ "$status" != healthy ]]; then
      all_healthy=false
      break
    fi
  done
  if [[ "$all_healthy" == true ]]; then
    healthy=true
    break
  fi
  sleep 2
done

if [[ "$healthy" != true ]]; then
  printf '[deploy] ERROR: service health check timed out; recent logs follow\n' >&2
  docker compose -f docker/compose.yaml logs --tail=60 "${check_services[@]}" >&2 || true
  exit 1
fi

printf '[deploy] Health checks passed\n'
docker compose -f docker/compose.yaml ps "${check_services[@]}"
REMOTE_SCRIPT

info "Deployment completed"
