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
            case "$expected:$*" in
                stable:*'--print-column=3'*'TRUE Stable stable FALSE Beta beta FALSE Development development'*|\
                beta:*'--print-column=3'*'FALSE Stable stable TRUE Beta beta FALSE Development development'*|\
                development:*'--print-column=3'*'FALSE Stable stable FALSE Beta beta TRUE Development development'*) echo "$choice" ;;
                *) return 1 ;;
            esac ;;
        *) echo Install ;;
    esac
}
run_with_progress() { shift 2; echo "$*"; }
start_manager() { :; }
call_manager() { :; }
for expected in stable beta development; do
    choice=$expected
    actual=$(setup ready '' '' "$expected")
    test "$actual" = "install --progress --channel $choice"
done
expected=beta
choice=stable
test "$(setup ready '' '' beta)" = "install --progress --channel stable"
choice=retained
test "$(setup ready '' /existing beta)" = "install --progress"
choice=cancel
if setup ready '' '' beta; then
    echo 'Cancelling channel selection should cancel setup' >&2
    exit 1
fi
TEST
} | sh -eu
