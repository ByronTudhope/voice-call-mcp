; Internal ARI probe only. No SIP endpoint enters this context.
[voice-call-health]
exten => s,1,Answer()
 same => n,Set(TIMEOUT(absolute)=15)
 same => n,Echo()
 same => n,Hangup()
