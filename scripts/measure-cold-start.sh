#!/usr/bin/env bash
# Cold-start benchmark for the Chat Demo WebView wrapper.
#
# Requires adb on PATH, or set ADB=/path/to/adb.
# Usage: scripts/measure-cold-start.sh [iterations]
# Optional overrides: PACKAGE, ACTIVITY

ADB="${ADB:-adb}"
PACKAGE="${PACKAGE:-com.example.chatdemo}"
ACTIVITY="${ACTIVITY:-$PACKAGE/.MainActivity}"
ITERATIONS="${1:-5}"

to_ms() {
    # Converts values like "1s234ms" or "567ms" printed by ActivityTaskManager.
    local value="$1"
    if [[ "$value" =~ ([0-9]+)s([0-9]+)ms ]]; then
        echo $(( ${BASH_REMATCH[1]} * 1000 + ${BASH_REMATCH[2]} ))
    elif [[ "$value" =~ ^([0-9]+)ms$ ]]; then
        echo "${BASH_REMATCH[1]}"
    elif [[ "$value" =~ ^([0-9]+)$ ]]; then
        echo "$value"
    else
        echo ""
    fi
}

median() {
    sort -n | awk '{ a[NR] = $1 } END {
        if (NR == 0) print "n/a"
        else if (NR % 2) print a[(NR + 1) / 2]
        else print (a[NR / 2] + a[NR / 2 + 1]) / 2
    }'
}

mean() {
    awk '{ sum += $1; n++ } END { if (n == 0) print "n/a"; else printf "%.0f", sum / n }'
}

totals=()
waits=()
fully=()

echo "Package: $PACKAGE / $ACTIVITY, iterations: $ITERATIONS"
for i in $(seq 1 "$ITERATIONS"); do
    "$ADB" shell am force-stop "$PACKAGE" >/dev/null 2>&1
    sleep 1.5
    "$ADB" logcat -c >/dev/null 2>&1
    start_output=$("$ADB" shell am start -W -n "$ACTIVITY" 2>&1 | tr -d '\r')
    total=$(echo "$start_output" | awk '/TotalTime:/ { print $2 }')
    wait_time=$(echo "$start_output" | awk '/WaitTime:/ { print $2 }')
    sleep 1
    fully_value=$("$ADB" logcat -d 2>/dev/null | tr -d '\r' \
        | grep -E "Fully drawn $PACKAGE/" | tail -1 \
        | sed -E 's/.*\+([0-9]+(s[0-9]+)?ms)$/\1/')
    fully_ms=$(to_ms "$fully_value")
    if [ -z "$fully_ms" ]; then
        fully_ms="n/a"
    fi
    echo "run $i: TotalTime=${total:-?}ms WaitTime=${wait_time:-?}ms FullyDrawn=${fully_ms}ms"
    [ -n "$total" ] && totals+=("$total")
    [ -n "$wait_time" ] && waits+=("$wait_time")
    [ "$fully_ms" != "n/a" ] && fully+=("$fully_ms")
done

report() {
    local label="$1"
    shift
    if [ "$#" -eq 0 ]; then
        echo "$label: n/a"
        return
    fi
    printf "%s: median=%.0fms mean=%.0fms (n=%d)\n" "$label" \
        "$(printf '%s\n' "$@" | median)" \
        "$(printf '%s\n' "$@" | mean)" \
        "$#"
}

report "TotalTime" ${totals[@]+"${totals[@]}"}
report "WaitTime" ${waits[@]+"${waits[@]}"}
report "FullyDrawn" ${fully[@]+"${fully[@]}"}
