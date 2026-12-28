#!/bin/sh
# Exercise the launcher's setup function without opening a desktop or starting a service.
set -eu
launcher=manager/native/linux/voice-call-mcp
{
    sed -n '/^setup() {$/,/^}$/p' "$launcher"
    cat <<'TEST'
title=Test
zenity() {
    case "$*" in
        *'Release channel'*)
            case "$choice" in
                cancel|retained) return 1 ;;
            esac
            case "$*" in
                *'--print-column=3'*'TRUE Stable stable FALSE Beta beta FALSE Development development'*) echo "$choice" ;;
                *) return 1 ;;
            esac ;;
        *) echo Install ;;
    esac
}
run_with_progress() { shift 2; echo "$*"; }
start_manager() { :; }
call_manager() { :; }
for choice in stable beta development; do
    actual=$(setup ready '' '')
    test "$actual" = "install --progress --channel $choice"
done
choice=retained
test "$(setup ready '' /existing)" = "install --progress"
choice=cancel
if setup ready '' ''; then
    echo 'Cancelling channel selection should cancel setup' >&2
    exit 1
fi
TEST
} | sh -eu
