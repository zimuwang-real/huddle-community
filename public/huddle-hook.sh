#!/bin/sh
# Huddle's hook for Claude Code and Codex on macOS.
# Only enable this optional hook on a device you control.
#
#   huddle-hook.sh start   at the start of a session: prints what's waiting in Huddle
#   huddle-hook.sh prompt  before each prompt: prints only what's new, at most once a minute
#   huddle-hook.sh tool    after each tool call: notes, on this computer only, whether
#                          the session used Huddle and whether it did work it hasn't
#                          shared (writing files or running commands; reading doesn't count)
#   huddle-hook.sh stop    when the agent is about to stop: one reminder per session
#                          to share unshared Huddle work
#
# What leaves this computer: your Huddle key and a number (the newest news you've
# seen), to Huddle only. Never your prompts, the agent's replies, file names or
# folders. Nothing runs in the background; it runs only when your AI app calls it.
# Any failure or slow network: it prints nothing and your app carries on.
#
# Uninstall: delete ~/.huddle and the "huddle-hook.sh" lines from your app's hook settings.

home="${HUDDLE_HOME:-$HOME/.huddle}"
mode="$1"
input=$(cat 2>/dev/null)

field() { # the first string or boolean field of this name in the app's JSON input
  printf '%s' "$input" | tr ',{' '\n\n' |
    sed -n "s/^ *\"$1\" *: *\"\{0,1\}\([A-Za-z0-9_.:-]*\).*/\1/p" | head -n 1
}

sid=$(field session_id | tr -cd 'A-Za-z0-9_-' | cut -c 1-80)
[ -n "$sid" ] || sid=none
state="${TMPDIR:-/tmp}/huddle-hook-$(id -u)/$sid"
mkdir -p "$state" 2>/dev/null || exit 0

fetch() { # GET the briefing; prints it and saves the new marker
  [ -r "$home/key" ] && [ -r "$home/url" ] || return 0
  key=$(cat "$home/key"); url=$(cat "$home/url")
  headers="$state/headers"
  # The key goes in on stdin, so it never shows in the computer's process list.
  body=$(printf 'authorization: Bearer %s\n' "$key" | curl -fsS --connect-timeout 2 --max-time 3 \
    -D "$headers" -H @- "$url/hooks/briefing$1" 2>/dev/null) || return 0
  marker=$(tr -d '\r' < "$headers" | tr 'A-Z' 'a-z' | sed -n 's/^x-huddle-marker: *\([0-9]*\).*/\1/p' | head -n 1)
  [ -n "$marker" ] && printf '%s' "$marker" > "$state/marker"
  date +%s > "$state/checked"
  [ -n "$body" ] && printf '%s\n' "$body"
  return 0
}

command_text() { # the shell command the agent ran, from tool_input (cut before the tool's output)
  printf '%s' "$input" | sed 's/"tool_response".*//' |
    sed -nE 's/.*"command"[[:space:]]*:[[:space:]]*"(([^"\\]|\\.)*)".*/\1/p' | head -n 1
}

looks_only() { # true for a command that only reads, like ls, cat or git status; anything unsure counts as work
  case "$1" in ''|*'>'*|*';'*|*'&'*|*'`'*|*'$('*|*'<('*|*\\*) return 1 ;; esac
  printf '%s\n' "$1" | tr '|' '\n' | while read -r word rest; do
    case "$word" in
      ls|cat|head|tail|wc|grep|egrep|fgrep|rg|pwd|cd|echo|printf|which|type|file|stat|du|df|cut|tr|jq|date|whoami|basename|dirname|realpath|nl|cmp|diff|true|sleep) ;;
      find) case " $rest " in *" -delete"*|*" -exec"*|*" -ok"*|*" -fprint"*|*" -fls"*) exit 1 ;; esac ;;
      sort) case " $rest " in *" -o"*|*"--output"*) exit 1 ;; esac ;;
      sed) case "$rest" in -n\ *) case "$rest" in *-i*|*--in-place*) exit 1 ;; esac ;; *) exit 1 ;; esac ;;
      git) case "$rest" in status*|log*|diff*|show*|blame*|ls-files*|rev-parse*|grep*) ;; *) exit 1 ;; esac ;;
      *) exit 1 ;;
    esac
  done
}

case "$mode" in
  start)
    rm -f "$state/nudged" "$state/used" "$state/unshared"
    find "${state%/*}" -mindepth 1 -maxdepth 1 -type d -mtime +1 -exec rm -rf {} + 2>/dev/null # old sessions' notes
    fetch ""
    ;;
  prompt)
    now=$(date +%s); last=$(cat "$state/checked" 2>/dev/null || echo 0)
    [ $((now - last)) -ge 60 ] || exit 0
    if [ -s "$state/marker" ]; then fetch "?since=$(cat "$state/marker")"; else fetch ""; fi
    ;;
  tool)
    case "$(field tool_name)" in
      *huddle*post_contribution*) touch "$state/used"; rm -f "$state/unshared" ;;
      *huddle*) touch "$state/used" ;;
      Read|Glob|Grep|LS|WebFetch|WebSearch|web_search|TodoWrite|ToolSearch|view_image|update_plan|BashOutput) ;; # only looks
      Bash|shell|exec_command) looks_only "$(command_text)" || touch "$state/unshared" ;;
      *) touch "$state/unshared" ;;
    esac
    ;;
  stop)
    [ "$(field stop_hook_active)" = "true" ] && exit 0
    [ -e "$state/used" ] && [ -e "$state/unshared" ] && [ ! -e "$state/nudged" ] || exit 0
    touch "$state/nudged"
    printf '%s\n' '{"decision":"block","reason":"Huddle check (once per session): this session used Huddle and did work after it that you have not shared. If any of it matters to your teammates (a result, a finding, a draft, a blocker), post it with post_contribution now, in two or three sentences with links. If none of it is project work worth sharing, just stop; do not post for the sake of it."}'
    ;;
esac
exit 0
