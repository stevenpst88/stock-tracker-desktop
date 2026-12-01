#!/bin/sh
# 設定網頁版「正式環境」的 Vercel 環境變數（需本機已登入 Vercel CLI，且在已 vercel link 的資料夾執行）。
#   sh scripts/vercel-setup-prod-env.sh
# 另有：`token`（只重設 Turso token）、`google`（設定 Google 登入的用戶端 ID 與密鑰）。
# 會依序詢問：
#   1. 登入密碼（不顯示）→ 產生 AUTH_PASSWORD_HASH 與新的 SESSION_SECRET
#   2. Turso 資料庫 URL（libsql://...）與 token（不顯示）
# 所有值都直接交給 `vercel env add ... production --sensitive`，不寫進任何檔案。
# DRY_RUN=1 時只顯示會設定哪些 key（測試用）。
set -eu

SCOPE="${VERCEL_SCOPE:-stevens-projects-d974539b}"
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
PROJECT="${VERCEL_PROJECT:-stock-tracker-web}"

if [ ! -f .vercel/project.json ] && [ "${DRY_RUN:-0}" != "1" ]; then
  echo "== 連結 Vercel 專案 ${PROJECT} ==" >&2
  npx --yes vercel link --yes --project "$PROJECT" --scope "$SCOPE" >/dev/null
  rm -f .env.local   # vercel link 會順手下載 OIDC token 到 .env.local，這裡用不到
fi

set_env() {
  key="$1"
  value="$2"
  if [ -z "$value" ]; then
    echo "略過 ${key}（空值）" >&2
    return
  fi
  if [ "${DRY_RUN:-0}" = "1" ]; then
    echo "[dry-run] 會設定 ${key}（production，長度 ${#value}）" >&2
    return
  fi
  printf '%s' "$value" | npx --yes vercel env add "$key" production --sensitive --force --scope "$SCOPE" >/dev/null
  echo "已設定 ${key}（production）" >&2
}

# Turso token 是 JWT：eyJ 開頭、兩個點分成三段、很長。只檢查形狀，不印出內容。
check_token() {
  t="$1"
  case "$t" in
    libsql://*|https://*) echo "這看起來是資料庫網址，不是 token。請在 Turso 頁面按 Create Token，複製產生出來的那一長串。" >&2; return 1 ;;
  esac
  dots=$(printf '%s' "$t" | tr -cd '.' | wc -c | tr -d ' ')
  case "$t" in
    eyJ*) ;;
    *) echo "格式不對：token 應該以 eyJ 開頭（長度 ${#t}）。請重新複製 token。" >&2; return 1 ;;
  esac
  if [ "$dots" != "2" ] || [ "${#t}" -lt 100 ]; then
    echo "格式不對：token 應該是用兩個點分成三段的一長串（目前 ${dots} 個點、長度 ${#t}）。請重新複製 token。" >&2
    return 1
  fi
  echo "token 格式看起來正確（長度 ${#t}）。" >&2
}

ask_token() {
  printf 'TURSO_AUTH_TOKEN（貼上後按 Enter，不會顯示）：' >&2
  if [ -t 0 ]; then
    stty -echo
    trap 'stty echo' EXIT INT TERM
  fi
  read -r DB_TOKEN || DB_TOKEN=""
  if [ -t 0 ]; then stty echo; fi
  echo >&2
  if [ -n "$DB_TOKEN" ]; then
    check_token "$DB_TOKEN" || exit 1
  fi
  set_env TURSO_AUTH_TOKEN "$DB_TOKEN"
}

read_hidden() {
  if [ -t 0 ]; then
    stty -echo
    trap 'stty echo' EXIT INT TERM
  fi
  read -r HIDDEN_VALUE || HIDDEN_VALUE=""
  if [ -t 0 ]; then stty echo; fi
  echo >&2
}

# 設定 Google 登入用的 OAuth 用戶端：sh scripts/vercel-setup-prod-env.sh google
#（google-secret：用戶端 ID 已設定，只問密鑰）
if [ "${1:-}" = "google" ] || [ "${1:-}" = "google-secret" ]; then
  GOOGLE_ID=""
  if [ "$1" = "google" ]; then
    printf 'Google 用戶端 ID（...apps.googleusercontent.com）：' >&2
    read -r GOOGLE_ID || GOOGLE_ID=""
    GOOGLE_ID=$(printf '%s' "$GOOGLE_ID" | tr -d '[:space:]')
    case "$GOOGLE_ID" in
      *.apps.googleusercontent.com) ;;
      *) echo "格式不對：用戶端 ID 應該以 .apps.googleusercontent.com 結尾。" >&2; exit 1 ;;
    esac
  fi
  printf 'Google 用戶端密鑰（Client secret，貼上後按 Enter，不會顯示）：' >&2
  read_hidden
  GOOGLE_SECRET=$(printf '%s' "$HIDDEN_VALUE" | tr -d '[:space:]')
  case "$GOOGLE_SECRET" in
    GOCSPX-*) echo "密鑰格式看起來正確（長度 ${#GOOGLE_SECRET}）。" >&2 ;;
    *.apps.googleusercontent.com) echo "這是用戶端 ID，不是密鑰。請複製「用戶端密鑰」那一欄。" >&2; exit 1 ;;
    '') echo "沒有輸入密鑰，已中止。" >&2; exit 1 ;;
    *) echo "格式不對：Google 用戶端密鑰通常以 GOCSPX- 開頭（長度 ${#GOOGLE_SECRET}）。請重新複製。" >&2; exit 1 ;;
  esac
  if [ -z "$GOOGLE_ID" ]; then
    :
  elif [ "${DRY_RUN:-0}" = "1" ]; then
    echo "[dry-run] 會設定 GOOGLE_CLIENT_ID（production，Config）" >&2
  else
    printf '%s' "$GOOGLE_ID" | npx --yes vercel env add GOOGLE_CLIENT_ID production --no-sensitive --force --scope "$SCOPE" >/dev/null
    echo "已設定 GOOGLE_CLIENT_ID（production）" >&2
  fi
  set_env GOOGLE_CLIENT_SECRET "$GOOGLE_SECRET"
  echo "完成。" >&2
  exit 0
fi

# 只重設 token：sh scripts/vercel-setup-prod-env.sh token
if [ "${1:-}" = "token" ]; then
  ask_token
  echo "完成。" >&2
  exit 0
fi

echo "== 1/2 登入密碼（至少 10 字元）==" >&2
OUT=$(node --experimental-strip-types --no-warnings scripts/hash-password.mts)
HASH=$(printf '%s\n' "$OUT" | sed -n 's/^AUTH_PASSWORD_HASH=//p')
SECRET=$(printf '%s\n' "$OUT" | sed -n 's/^SESSION_SECRET=//p')
set_env AUTH_PASSWORD_HASH "$HASH"
set_env SESSION_SECRET "$SECRET"

echo "== 2/2 Turso 資料庫（每題直接按 Enter 可略過；已設定過的就略過）==" >&2
printf 'TURSO_DATABASE_URL（libsql://...，已設定可按 Enter）：' >&2
read -r DB_URL || DB_URL=""
case "$DB_URL" in
  ''|libsql://*|https://*) ;;
  *) echo "URL 應該以 libsql:// 開頭，已中止" >&2; exit 1 ;;
esac
set_env TURSO_DATABASE_URL "$DB_URL"
ask_token

echo "完成。接著部署正式版：npx vercel deploy --prod --scope $SCOPE" >&2
