These streams are SYNTHETIC. They were written by hand to exercise record/stream.mjs and are not recordings of a real
session. The event shapes follow what `claude -p --output-format stream-json --verbose` printed in small probes
(system init, assistant and user messages, rate_limit_event, result). Ids, paths and costs are invented.
The shapes for a budget stop and a turn limit were NOT seen in a real stream: they follow the documented result subtypes.
