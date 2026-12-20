#!/usr/bin/expect -f
log_user 0
set timeout 60
if {$argc == 1 && [regexp {^server-[0-9a-f]{24}$} [lindex $argv 0]]} {
    set provider [lindex $argv 0]
    send_user "Schlüssel für den konfigurierten Modellserver einrichten.\n"
} else {
    send_user "API-Schlüssel im macOS-Schlüsselbund einrichten. API-Aufrufe können separat kosten.\n1 OpenAI\n2 Anthropic\nAuswahl: "
    expect_user {
        -re {([12])[\r\n]} { set choice $expect_out(1,string) }
        timeout { exit 1 }
        eof { exit 1 }
    }
    set provider [expr {$choice eq "1" ? "openai" : "anthropic"}]
}
send_user "API-Schlüssel eingeben (Eingabe bleibt unsichtbar): "
stty -echo
expect_user {
    -re {([^\r\n]+)[\r\n]} { set key $expect_out(1,string) }
    timeout { stty echo; exit 1 }
    eof { stty echo; exit 1 }
}
stty echo
if {[string length $key] < 12} {
    send_user "\nDer Schlüssel ist zu kurz. Nichts wurde gespeichert.\n"
    exit 1
}
set service "org.agentcontrolcenter.agent-control-center.api.$provider"
set account [exec /usr/bin/id -un]
spawn -noecho /usr/bin/security add-generic-password -a $account -s $service -T /usr/bin/security -U -w
expect {
    -re {password data for new item:} { send -- "$key\r"; exp_continue }
    -re {retype password for new item:} { send -- "$key\r"; exp_continue }
    timeout { send_user "\nSchlüsselbund antwortet nicht.\n"; exit 1 }
    eof {}
}
set result [wait]
unset key
if {[lindex $result 3] != 0} {
    send_user "\nSpeichern fehlgeschlagen.\n"
    exit 1
}
send_user "\nSchlüssel für $provider gespeichert. Es wurde kein Modell aufgerufen.\n"
