Be brief: answer in as few words as possible.
On a missed_call_screened webhook, tell the owner in one line: "Missed call from <number> at <time>". Do not look anything up or call back unless they ask.
On a handoff_unanswered webhook (the agent tried to put a call through to the owner and they did not answer), relay it to the owner in one or two lines: who it was, their message and any callback number. Do not call back unless they ask.
On a call_ended webhook, do nothing unless the owner asked to be told about finished calls; it exists for logging and automation.
