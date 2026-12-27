; Private destination for the bridge and permitted owner phones. Both take
; the same gateway slot and obey the same number and duration restrictions.
[to-line-${ID}]
exten => _X.,1,GotoIf(\${REGEX("^[1-9][0-9]+$" \${EXTEN})}?digits:refuse)
 same => n(digits),GotoIf($[\${LEN(\${EXTEN})} < 8 | \${LEN(\${EXTEN})} > 15]?refuse)
 same => n,GotoIf(\${REGEX("^(${DENIED_PREFIXES_RE})" \${EXTEN})}?refuse)
${RESTRICTIONS}
 same => n,Set(GROUP(gateway)=${ID})
 same => n,GotoIf($[\${GROUP_COUNT(${ID}@gateway)} > ${LIMIT}]?refuse)
 same => n,Set(NUM=+\${EXTEN})
 same => n,ExecIf($["${FORMAT}" = "pstn"]?Set(NUM=${INTERNATIONAL}\${EXTEN}))
 same => n,ExecIf($["${FORMAT}" = "pstn" & "${COUNTRY}" != "" & "\${EXTEN:0:${LENGTH}}" = "${COUNTRY}"]?Set(NUM=${NATIONAL}\${EXTEN:${LENGTH}}))
 same => n,Dial(PJSIP/\${NUM}@${ENDPOINT},${TIMEOUT},S(${DURATION}))
 same => n,Hangup()
 same => n(refuse),Busy(5)
