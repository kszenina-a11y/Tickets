#!/usr/bin/env bash
# Каток «Лужники»: 1 января 2027, сеансы с 15:00 до 20:00 (начало), нужно 3 билета.
# Перед запуском: export TG_TOKEN=... TG_CHAT_ID=...
cd "$(dirname "$0")"
export DATES=2027-01-01 TIME_FROM=15:00 TIME_TO=20:00 MIN_SEATS=3
export INTERVAL_MIN="${INTERVAL_MIN:-5}"
exec node watcher.js
