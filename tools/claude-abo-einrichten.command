#!/usr/bin/expect -f

# Keep the CLI output private. Only the browser link and our own messages are shown.
log_user 0
set timeout 600
set stty_init "rows 40 columns 320"
set env(COLUMNS) 320
foreach key {ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL ANTHROPIC_PROFILE ANTHROPIC_IDENTITY_TOKEN_FILE ANTHROPIC_FEDERATION_RULE_ID ANTHROPIC_ORGANIZATION_ID CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY CLAUDE_CODE_USE_GATEWAY CLAUDE_CODE_OAUTH_TOKEN CLAUDECODE} {
    unset -nocomplain env($key)
}

set cli [file join $env(HOME) .local bin claude]
set service org.agentcontrolcenter.agent-control-center.claude-abo
set account [exec /usr/bin/id -un]
set token ""
send_user "Claude-Abo für beide Claude-Rollen im Agent Control Center einrichten.\nBestätige die Anmeldung mit deinem Claude-Abo im Browser.\n"
spawn -noecho $cli setup-token
match_max 16000
expect {
    -re {(sk-ant-oat[0-9]{2}-[A-Za-z0-9_-]{20,})(?:\x1b\[[0-9;]*m)*[ \t]*[\r\n]} {
        set token $expect_out(1,string)
    }
    -re {(https://(?:claude\.ai|platform\.claude\.com|console\.anthropic\.com)/[^[:space:]\x1b]+)(?:[[:space:]]|\x1b)} {
        send_user "\nFalls sich der Browser nicht öffnet, verwende diesen Anthropic-Link:\n$expect_out(1,string)\n"
        exp_continue -continue_timer
    }
    -re {(?i)(paste code here|paste.*authorization code|enter.*authorization code)[^\r\n]*:} {
        send_user "\nFalls Anthropic dir einen Bestätigungscode zeigt, füge ihn hier im Terminal ein und drücke Enter:\n"
        stty -echo
        expect_user {
            -re {([^\r\n]+)[\r\n]} { set code $expect_out(1,string) }
            timeout { set code "" }
            eof { set code "" }
        }
        stty echo
        if {$code eq ""} {
            send_user "\nDie Bestätigung konnte nicht abgeschlossen werden.\n"
            exit 1
        }
        send -- "$code\r"
        unset code
        exp_continue -continue_timer
    }
    eof {}
    timeout {}
}
if {$token eq ""} {
    send_user "\nAnthropic hat in diesem Versuch keinen Abo-Token ausgegeben. Der Agentenzugang wurde nicht geändert.\n"
    exit 1
}
expect eof
set result [wait]
if {[lindex $result 3] != 0} {
    send_user "\nClaude Code hat die Einrichtung nicht erfolgreich abgeschlossen.\n"
    exit 1
}

send_user "\nPrüfe den Token mit einem kurzen Claude-Aufruf, bevor er gespeichert wird.\n"
set env(CLAUDE_CODE_OAUTH_TOKEN) $token
set rejected [catch {exec $cli -p --model sonnet --effort low --permission-mode plan --restricted --strict-mcp-config --disable-slash-commands --no-session-persistence --tools "" --output-format json -- "Antworte ausschließlich mit OK." < /dev/null 2>@1} response]
unset env(CLAUDE_CODE_OAUTH_TOKEN)
if {$rejected || ![regexp {"result"[ \t]*:[ \t]*"OK[.!]?"} $response]} {
    send_user "\nEin echter Claude-Aufruf konnte den Abo-Token nicht bestätigen. Der Schlüsselbund-Eintrag wurde nicht geändert.\n"
    exit 1
}
unset response

set timeout 20
spawn -noecho /usr/bin/security add-generic-password -a $account -s $service -T /usr/bin/security -U -w
expect {
    -re {password data for new item:} { send -- "$token\r"; exp_continue }
    -re {retype password for new item:} { send -- "$token\r"; exp_continue }
    eof {}
    timeout { send_user "\nDer macOS-Schlüsselbund hat nicht geantwortet.\n"; exit 1 }
}
set result [wait]
if {[lindex $result 3] != 0 || [catch {exec /usr/bin/security find-generic-password -a $account -s $service -w} stored] || $stored ne $token} {
    send_user "\nDer Token konnte nicht im macOS-Schlüsselbund bestätigt werden.\n"
    exit 1
}
unset token stored
send_user "\nDer gemeinsame Claude-Abo-Token ist im macOS-Schlüsselbund hinterlegt.\n"
